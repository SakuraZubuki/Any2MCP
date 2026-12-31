import { commands } from '../editor/bridge.js'
import { scriptDigest } from '../editor/host.js'

const lines = 'pear\napple\npear\nlime'
const words = 'green Tea'
const examples: Record<(typeof commands)[number], [string, string, string, string]> = {
  'editor.action.transformToUppercase': ['uppercase', 'Convert to uppercase', words, 'GREEN TEA'],
  'editor.action.transformToLowercase': ['lowercase', 'Convert to lowercase', words, 'green tea'],
  'editor.action.transformToTitlecase': ['titlecase', 'Convert to title case', words, 'Green Tea'],
  'editor.action.transformToSnakecase': [
    'snakecase',
    'Convert to snake_case',
    'greenTea',
    'green_tea',
  ],
  'editor.action.transformToCamelcase': ['camelcase', 'Convert to camelCase', words, 'greenTea'],
  'editor.action.transformToKebabcase': [
    'kebabcase',
    'Convert to kebab-case',
    'greenTea',
    'green-tea',
  ],
  'editor.action.transformToPascalcase': ['pascalcase', 'Convert to PascalCase', words, 'GreenTea'],
  'editor.action.sortLinesAscending': [
    'sort_ascending',
    'Sort lines in ascending order',
    lines,
    'apple\nlime\npear\npear',
  ],
  'editor.action.sortLinesDescending': [
    'sort_descending',
    'Sort lines in descending order',
    lines,
    'pear\npear\nlime\napple',
  ],
  'editor.action.removeDuplicateLines': [
    'remove_duplicates',
    'Remove duplicate lines, keeping the first occurrence',
    lines,
    'pear\napple\nlime',
  ],
  'editor.action.reverseLines': [
    'reverse_lines',
    'Reverse the order of the lines',
    lines,
    'lime\npear\napple\npear',
  ],
}
export const actions = commands.map((command) => {
  const [name, description, input, expected] = examples[command]
  return { command, name: 'code_' + name, description, input, expected }
})

// Executed by VS Code's extension test host. The only command IDs are fixed
// at build time. The private Unix socket carries data and numeric indices.
export const suite =
  'const actions=' +
  JSON.stringify(actions) +
  '\n' +
  String.raw`
const vscode=require('vscode')
const path=require('node:path')
const base=path.dirname(__dirname)
const requireState=ok=>{if(!ok) throw Error()}
const validText=s=>typeof s==='string'&&s.length<=4096&&!/[\r\0]/.test(s)&&Buffer.from(s).toString()===s

async function open(){
  const folders=vscode.workspace.workspaceFolders
  requireState(!vscode.workspace.isTrusted && folders?.length===1 &&
    folders[0].uri.scheme==='file' && folders[0].uri.fsPath===path.join(base,'workspace'))
  const doc=await vscode.workspace.openTextDocument({language:'plaintext',content:'Ready'})
  const editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false})
  const owned=()=>vscode.window.activeTextEditor===editor && editor.document===doc &&
    doc.isUntitled && doc.uri.scheme==='untitled' && doc.languageId==='plaintext' && !doc.isClosed &&
    !vscode.workspace.isTrusted
  const select=(start,end)=>{
    requireState(owned()&&Number.isInteger(start)&&Number.isInteger(end)&&start>=1&&end>=start&&end<=doc.lineCount)
    const range=new vscode.Selection(doc.lineAt(start-1).range.start,doc.lineAt(end-1).range.end)
    editor.selection=range
    return range
  }
  const replace=async (range,value)=>{
    requireState(owned()&&validText(value))
    if(doc.getText(range)!==value)
      requireState(await editor.edit(edit=>edit.replace(range,value),{undoStopBefore:true,undoStopAfter:true}))
    requireState(owned())
  }
  const reset=async value=>{
    await replace(select(1,doc.lineCount),value)
    requireState(doc.getText()===value)
  }
  const close=async()=>{
    if(owned()) await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor')
  }
  try{
    const available=await vscode.commands.getCommands(true)
    const evidence=[]
    for(const action of actions){
      if(!available.includes(action.command)){evidence.push('missing');continue}
      // A candidate must work on a bounded selection without touching either neighbour.
      await reset('Header\n'+action.input+'\nFooter')
      select(2,doc.lineCount-1)
      try { await vscode.commands.executeCommand(action.command) }
      catch { requireState(owned());evidence.push('mismatch');continue }
      requireState(owned())
      evidence.push(doc.getText()==='Header\n'+action.expected+'\nFooter'?'verified':'mismatch')
    }
    let undo=false
    if(available.includes('undo')){
      await reset('First')
      await reset('Second')
      await vscode.commands.executeCommand('undo')
      requireState(owned())
      undo=doc.getText()==='First'
    }
    const history=[]
    let first=1,last=1,version
    const snapshot=(changed)=>{
      const range=select(first,last)
      const text=doc.getText()
      requireState(validText(text))
      version=doc.version
      return {text,lineCount:doc.lineCount,selection:{startLine:first,endLine:last},selectedText:doc.getText(range),changed,canUndo:history.length>0}
    }
    const run=async request=>{
      requireState(owned())
      if(version===undefined){
        requireState(request.op==='begin' && request.version===vscode.version)
        await reset(request.text)
        last=doc.lineCount
        return {evidence,undo,initial:snapshot(false)}
      }
      // Manual edits or a different active document must never become model input.
      requireState(doc.version===version)
      if(request.op==='read')return snapshot(false)
      if(request.op==='select'){
        first=request.startLine
        last=request.endLine
        return snapshot(false)
      }
      const text=doc.getText()
      if(request.op==='undo'){
        requireState(undo && history.length)
        const prior=history.pop()
        await vscode.commands.executeCommand('undo')
        requireState(owned()&&doc.getText()===prior.text)
        first=prior.first
        last=prior.last
        return snapshot(text!==prior.text)
      }
      const before=doc.lineCount
      const range=select(first,last)
      const prefix=text.slice(0,doc.offsetAt(range.start)),suffix=text.slice(doc.offsetAt(range.end))
      if(request.op==='replace'){
        requireState(validText(request.text)&&validText(prefix+request.text+suffix))
        await replace(range,request.text)
        requireState(doc.getText()===prefix+request.text+suffix)
      }else{
        const i=request.index
        requireState(request.op==='command' && Number.isInteger(i) && evidence[i]==='verified' && !range.isEmpty)
        await vscode.commands.executeCommand(actions[i].command)
      }
      requireState(owned())
      const after=doc.getText()
      requireState(after.length>=prefix.length+suffix.length&&after.startsWith(prefix)&&after.endsWith(suffix))
      if(undo && version!==doc.version){
        if(text===after){
          // Some VS Code transformations create an undo stop even on equal text.
          await vscode.commands.executeCommand('undo')
          requireState(owned() && doc.getText()===text)
        }else{
          if(history.length>=64)history.shift()
          history.push({text,first,last})
        }
      }
      last+=doc.lineCount-before
      return snapshot(text!==after)
    }
    return {run,close}
  }catch(e){await close();throw e}
}

exports.run=async()=>{
  const socket=require('node:net').connect(path.join(base,'live.sock'))
  socket.on('error',()=>socket.destroy())
  socket.setTimeout(15*60*1000,()=>socket.destroy())
  const reader=require('node:readline').createInterface({input:socket,crlfDelay:Infinity})
  socket.on('close',()=>reader.close())
  let instance
  try{
    instance=await open()
    const token=require('node:fs').readFileSync(path.join(base,'nonce'),'utf8')
    socket.write(JSON.stringify({token,version:vscode.version})+'\n')
    let next=1
    for await(const line of reader){
      requireState(line.length<32768)
      const {seq,request}=JSON.parse(line)
      requireState(seq===next++)
      const result=await instance.run(request)
      socket.write(JSON.stringify({seq,result})+'\n')
    }
  } catch {
    if(!socket.destroyed)socket.write('{"error":"CODE_DOCUMENT"}\n')
  } finally{
    reader.close()
    socket.end()
    if(instance)await instance.close()
  }
}
`
export const bridgeDigest = scriptDigest(suite)
