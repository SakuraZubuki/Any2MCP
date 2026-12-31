import { evaluateSequence } from './search.js'

// The list is compiled into the extension runner. No input or manifest string
// is evaluated as code, a file path or a command identifier.
export const commands = [
  'editor.action.transformToUppercase',
  'editor.action.transformToLowercase',
  'editor.action.transformToTitlecase',
  'editor.action.transformToSnakecase',
  'editor.action.transformToCamelcase',
  'editor.action.transformToKebabcase',
  'editor.action.transformToPascalcase',
  'editor.action.sortLinesAscending',
  'editor.action.sortLinesDescending',
  'editor.action.removeDuplicateLines',
  'editor.action.reverseLines',
] as const

export const metadata = {
  name: 'any2mcp-editor-lab',
  publisher: 'any2mcp',
  version: '1.0.0',
  engines: { vscode: '^1.80.0' },
  main: './extension.cjs',
  activationEvents: [],
  capabilities: { untrustedWorkspaces: { supported: true } },
}
export const settings = {
  'update.mode': 'none',
  'update.showReleaseNotes': false,
  'extensions.autoCheckUpdates': false,
  'extensions.autoUpdate': false,
  'extensions.ignoreRecommendations': true,
  'telemetry.telemetryLevel': 'off',
  'security.workspace.trust.startupPrompt': 'never',
  'security.workspace.trust.enabled': true,
  'workbench.startupEditor': 'none',
  'files.hotExit': 'off',
  'files.autoSave': 'off',
  'window.restoreWindows': 'none',
  'window.confirmBeforeClose': 'never',
  'git.enabled': false,
  'git.autoRepositoryDetection': false,
  'chat.disableAIFeatures': true,
  'workbench.enableExperiments': false,
}
export const extension = 'exports.activate = () => {}'
const prelude =
  'const allowed = ' +
  JSON.stringify(commands) +
  '\n' +
  String.raw`
const vscode=require('vscode')
const fs=require('node:fs')
const path=require('node:path')
const base=path.dirname(__dirname)
const stage=name=>fs.writeFileSync(path.join(base,'stage'),name,{mode:0o600})

async function documentTask(work) {
  stage('open')
  const doc=await vscode.workspace.openTextDocument({language:'plaintext',content:'Initial text'})
  stage('show')
  const editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false})
  const owned=()=>vscode.window.activeTextEditor===editor && editor.document===doc &&
    doc.isUntitled && doc.uri.scheme==='untitled' && doc.languageId==='plaintext' && !doc.isClosed
  const all=()=>new vscode.Selection(doc.positionAt(0),doc.positionAt(doc.getText().length))
  const perform=async(index,value)=>{
    if(!owned() || !Number.isInteger(index) || !allowed[index]) throw Error()
    stage('edit')
    if(!(await editor.edit(b=>b.replace(all(),value))) || !owned() || doc.getText()!==value) throw Error()
    editor.selection=all()
    stage('transform')
    await vscode.commands.executeCommand(allowed[index])
    if(!owned()) throw Error()
    return doc.getText()
  }
  try { return await work(perform) }
  finally {
    stage('close')
    if(owned()) await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor')
  }
}

async function probe() {
  const folders=vscode.workspace.workspaceFolders
  if(vscode.workspace.isTrusted || folders?.length!==1 ||
     folders[0].uri.scheme!=='file' || folders[0].uri.fsPath!==path.join(base,'workspace')) throw Error()
  const request=JSON.parse(fs.readFileSync(path.join(base,'request.json'),'utf8'))
  const list=await vscode.commands.getCommands(true)
  const available=allowed.map(id=>list.includes(id))
  if(vscode.version!==request.version) return {error:'EDITOR_CHANGED'}
`
const single = String.raw`  if(request.mode==='run') {
    if(!available[request.index] || JSON.stringify(available)!==JSON.stringify(request.available))
      return {error:'EDITOR_CHANGED'}
    const result=await documentTask(perform=>perform(request.index,request.input))
    return {available,index:request.index,result}
  }
  if(request.mode!=='learn')throw Error()
  let candidates=available.flatMap((ok,i)=>ok?[i]:[])
  const rounds=[]
  return documentTask(async perform=>{
    for (const pair of request.training) {
      const kept=[]
      for(const index of candidates)
        if(await perform(index,pair.input)===pair.output) kept.push(index)
      rounds.push(kept)
      candidates=kept
    }
    if(!candidates.length) return {error:'EDITOR_NO_MATCH'}
    if(candidates.length!==1) return {error:'EDITOR_AMBIGUOUS'}
    const index=candidates[0]
    // The last expected answer is never sent to VS Code.
    const result=await perform(index,request.holdout)
    return {available,index,result,rounds}
  })
`
const finish = String.raw`}

exports.run=async()=>{
  stage('setup')
  const report=await probe().catch(()=>({error:'EDITOR_DOCUMENT'}))
  fs.writeFileSync(path.join(base,'response.json'),JSON.stringify(report),{flag:'wx',mode:0o600})
}
`

// Preserve the exact legacy runner bytes (and digest) for one-step tools.
export const runner = prelude + single + finish
const sequence = String.raw`  const digest=s=>require('node:crypto').createHash('sha256').update(s).digest('hex')
  return documentTask(perform=>evaluateSequence(perform,available,request,digest)).catch(e=>{
    if(['EDITOR_INTERMEDIATE','EDITOR_OUTPUT','EDITOR_SEARCH_LIMIT'].includes(e?.message))return {error:e.message}
    throw e
  })
`
export const chainRunner = prelude + sequence + finish + '\n' + evaluateSequence.toString()
