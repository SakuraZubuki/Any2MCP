// This program is the only -c argument. JSON on stdin carries reviewed
// source snapshots separately from the positional argument data.
export const worker = String.raw`
import ast, hashlib, inspect, json, keyword, math, os, re, resource, sys, types

for limit, n in [(resource.RLIMIT_CPU, 2), (resource.RLIMIT_FSIZE, 0), (resource.RLIMIT_CORE, 0)]:
    resource.setrlimit(limit, (n, n))
if sys.platform.startswith("linux"):
    resource.setrlimit(resource.RLIMIT_AS, (256 << 20, 256 << 20))

class Invalid(Exception): pass

def ensure(test):
    if not test:
        raise Invalid()

def public(name):
    return (type(name) is str and re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]{0,62}", name)
        and not keyword.iskeyword(name) and name not in {
          "constructor","prototype","toString","valueOf","toLocaleString",
          "hasOwnProperty","isPrototypeOf","propertyIsEnumerable"})

def digest(data):
    return hashlib.sha256(data).hexdigest()

def file_hash(path):
    with open(path, "rb") as stream:
        data = stream.read((64 << 20) + 1)
    ensure(0 < len(data) <= 64 << 20)
    return digest(data)

def runtime(bridge, files):
    return digest(json.dumps([bridge, [file_hash(p) for p in files]]).encode())

def signature(name, args, line=0):
    return {"name":name, "line":line, "parameters":[{"name":k,"type":t} for k,t in args]}

def library(key):
    if key == "calendar":
        import calendar as mod
        choices = {"isleap": ("int",), "weekday": ("int",)*3, "monthrange": ("int",)*2}
    elif key == "math":
        mod = math
        choices = {name:("float",) for name in "ceil floor sqrt fabs degrees radians cos sin tan acos asin atan trunc".split()}
        choices["atan2"] = ("float", "float")
    elif key == "colorsys":
        import colorsys as mod
        choices = {name:("float",)*3 for name in "rgb_to_hsv hsv_to_rgb rgb_to_hls hls_to_rgb rgb_to_yiq yiq_to_rgb".split()}
    elif key == "unicodedata":
        import unicodedata as mod
        choices = {name:("str",) for name in ["category","east_asian_width","combining"]}
        choices["normalize"] = ("str","str")
    else:
        raise Invalid()
    methods, functions = [], {}
    for name, types_ in choices.items():
        fn = getattr(mod, name, None)
        try:
            params = list(inspect.signature(fn).parameters.values())
        except (ValueError,TypeError):
            continue
        if len(params) != len(types_) or any(p.kind not in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)
                or p.default is not p.empty or not public(p.name) for p in params):
            continue
        methods.append(signature(name, zip((p.name for p in params), types_)))
        functions[name] = fn
    return file_hash(mod.__file__), methods, functions

# The module is never imported or executed. Only plain, individually
# accepted function bodies may later be compiled into a function object.
BUILTINS = {f.__name__:f for f in (str,int,float,bool,len,abs,min,max,round,
            ValueError,TypeError,IndexError,ArithmeticError,RuntimeError)}
MEMBERS = set("lower upper strip lstrip rstrip title capitalize casefold replace split startswith endswith isdigit isalpha isalnum zfill get".split())
NODES = (ast.Assign, ast.Return, ast.If, ast.Raise, ast.Expr, ast.Name, ast.Load, ast.Store,
    ast.Constant, ast.UnaryOp, ast.UAdd, ast.USub, ast.Not, ast.BinOp, ast.Add, ast.Sub,
    ast.Mult, ast.Div, ast.FloorDiv, ast.Mod, ast.Pow, ast.BoolOp, ast.And, ast.Or,
    ast.Compare, ast.Eq, ast.NotEq, ast.Gt, ast.GtE, ast.Lt, ast.LtE, ast.In, ast.NotIn,
    ast.IfExp, ast.Tuple, ast.Dict, ast.Subscript, ast.Slice, ast.Call, ast.Attribute,
    ast.JoinedStr, ast.FormattedValue)

def verify(fn):
    a = fn.args
    args = a.posonlyargs + a.args
    if (not public(fn.name) or fn.decorator_list or getattr(fn,"type_params",None) or
        a.vararg or a.kwarg or a.kwonlyargs or a.defaults or not 1 <= len(args) <= 3 or
        len(set(p.arg for p in args)) != len(args)):
        return
    if any(not public(p.arg) or not isinstance(p.annotation, ast.Name)
           or p.annotation.id not in ("str","int","float","bool") for p in args):
        return
    nodes = [n for stmt in fn.body for n in ast.walk(stmt)]
    locals_ = {p.arg for p in args} | {n.id for n in nodes if type(n) is ast.Name and type(n.ctx) is ast.Store}
    for n in nodes:
        if type(n) not in NODES:
            return
        if isinstance(n,ast.Name) and (not public(n.id) or n.id not in locals_ and n.id not in BUILTINS):
            return
        if isinstance(n,ast.Assign) and any(type(t) is not ast.Name for t in n.targets):
            return
        if isinstance(n,ast.Expr) and not isinstance(n.value,ast.Constant):
            return
        if isinstance(n,ast.Constant) and type(n.value) not in (str,int,float,bool,type(None)):
            return
        if isinstance(n,ast.Attribute) and n.attr not in MEMBERS:
            return
        if isinstance(n,ast.Call) and not (isinstance(n.func,ast.Attribute) or
                isinstance(n.func,ast.Name) and n.func.id in BUILTINS and n.func.id not in locals_):
            return
        if isinstance(n,ast.BinOp) and isinstance(n.op,ast.Pow) and not (
            isinstance(n.right,ast.Constant) and type(n.right.value) is int and 0<=n.right.value<=8):
            return
        if isinstance(n,ast.FormattedValue) and n.format_spec is not None:
            parts = n.format_spec.values
            if (len(parts)!=1 or not isinstance(parts[0],ast.Constant)
                or not re.fullmatch(r"[0-9]{0,3}(?:\.[0-9]{1,2})?[dfs]?",parts[0].value)):
                return
        if isinstance(n,ast.Dict):
            if any(not isinstance(k,ast.Constant) or type(k.value) is not str for k in n.keys):
                return
            if len(set(k.value for k in n.keys))!=len(n.keys):
                return
    return signature(fn.name, [(p.arg,p.annotation.id) for p in args], fn.lineno)

def review(code):
    root = ast.parse(code, filename="<reviewed>")
    ensure(sum(1 for _ in ast.walk(root)) <= 4096)
    seen, methods, functions = set(), [], {}
    for i, fn in enumerate(root.body):
        if i==0 and isinstance(fn,ast.Expr) and isinstance(fn.value,ast.Constant) and type(fn.value.value) is str:
            continue
        ensure(type(fn) in (ast.FunctionDef, ast.AsyncFunctionDef) and fn.name not in seen)
        seen.add(fn.name)
        ensure(len(seen)<=64)
        item = verify(fn) if type(fn) is ast.FunctionDef else None
        if item:
            methods.append(item)
            functions[fn.name]=fn
    return digest(code.encode("utf8")), methods, functions

def bound(v):
    if type(v) is int:
        ensure(v.bit_length() <= 256)
    if type(v) in (str,tuple,list,dict):
        ensure(len(v)<=4096)
    if type(v) in (tuple,list,dict):
        items = v.values() if type(v) is dict else v
        ensure(all(type(x) in (str,int,float,bool) for x in items))
    return v

def multiply(x,y):
    if type(x) in (str,list,tuple) or type(y) in (str,list,tuple):
        a,b = (x,y) if type(x) in (str,list,tuple) else (y,x)
        if type(b) in (int,bool):
            ensure(len(a)*b<=4096)
    return x*y

def remainder(x,y):
    ensure(type(x) in (int,float,bool))
    return x%y

def pad(x,width):
    ensure(type(x) is str and type(width) is int and width<=4096)
    return x.zfill(width)

# Clamp operations that could otherwise allocate huge intermediate strings.
class Limits(ast.NodeTransformer):
    def limited(self,n):
        self.generic_visit(n)
        return ast.Call(ast.Name("_bound",ast.Load()),[n],[])
    visit_Tuple = visit_Dict = limited
    def visit_JoinedStr(self,n):
        # Preserve the JoinedStr node used by a format specification.
        for value in n.values:
            if isinstance(value,ast.FormattedValue):
                value.value = self.visit(value.value)
        return ast.Call(ast.Name("_bound",ast.Load()),[n],[])
    def visit_BinOp(self,n):
        self.generic_visit(n)
        if isinstance(n.op,(ast.Mult,ast.Mod)):
            n = ast.Call(ast.Name("_multiply" if isinstance(n.op,ast.Mult) else "_remainder",ast.Load()),[n.left,n.right],[])
        return ast.Call(ast.Name("_bound",ast.Load()),[n],[])
    def visit_Call(self,n):
        self.generic_visit(n)
        if isinstance(n.func,ast.Attribute) and n.func.attr=="zfill":
            n = ast.Call(ast.Name("_pad",ast.Load()),[n.func.value]+n.args,[])
        return ast.Call(ast.Name("_bound",ast.Load()),[n],[])

def selected(fn):
    for arg in fn.args.posonlyargs+fn.args.args:
        arg.annotation = None
    fn.returns = None
    tree = ast.fix_missing_locations(ast.Module(body=[Limits().visit(fn)],type_ignores=[]))
    module = compile(tree, "<reviewed>", "exec", dont_inherit=True)
    codes = [c for c in module.co_consts if type(c) is types.CodeType]
    ensure(len(codes)==1 and codes[0].co_name==fn.name)
    return types.FunctionType(codes[0],{"__builtins__":BUILTINS,"_multiply":multiply,
        "_remainder":remainder,"_pad":pad,"_bound":bound})

def convert(kind,value):
    if kind=="bool":
        return value=="true"
    return BUILTINS[kind](value)

def scalar(key,value):
    t=type(value)
    ensure(t in (str,int,float,bool))
    if t is int: ensure(abs(value) <= 9007199254740991)
    if t is float: ensure(math.isfinite(value))
    s = value if t is str else ("true" if value else "false") if t is bool else repr(value)
    ensure(0 < len(s.encode("utf-16-le")) <= 8192 and "\0" not in s)
    return {"key":key,"type":t.__name__,"value":s}

def encode(v):
    if type(v) is tuple:
        ensure(1<=len(v)<=8)
        return {"kind":"tuple","fields":[scalar(str(i),x) for i,x in enumerate(v)]}
    if type(v) is dict:
        ensure(1<=len(v)<=8 and all(public(k) for k in v))
        return {"kind":"record","fields":[scalar(k,x) for k,x in v.items()]}
    return {"kind":"scalar","fields":[scalar("value",v)]}

def invoke(mod,method,fn,args):
    if not mod:
        fn=selected(fn)
    values = [convert(p["type"],v) for p,v in zip(method["parameters"],args)]
    try:
        value=fn(*values)
    except (ValueError, TypeError, IndexError, ArithmeticError):
        return None
    # Recent Python releases expose Day as an IntEnum.
    if mod=="calendar":
        if method["name"]=="weekday": value=int(value)
        if method["name"]=="monthrange": value=(int(value[0]),value[1])
    return encode(value)

def main(r):
    mod=r.get("module")
    try:
        source, methods, functions = library(mod) if mod else review(r["code"])
    except (SyntaxError,Invalid,ValueError):
        return "source"
    # Bind the isolated interpreter, loaded stdlib files, their available
    # bytecode and the macOS framework, never caller-selected dependencies.
    files = {sys.executable}
    for m in list(sys.modules.values()):
        for prop in ("__file__", "__cached__"):
            path=getattr(m,prop,None)
            if path and os.path.isfile(path): files.add(path)
    for lib in ("Python","Python3"):
        path=os.path.join(sys.base_prefix,lib)
        if os.path.isfile(path): files.add(path)
    files=sorted(files)
    bridge=runtime(r["bridge"],files)
    meta={"version":"%d.%d.%d"%sys.version_info[:3],"methods":methods,
          "sourceDigest":source,"bridgeDigest":bridge}
    answer=None
    if "expected" in r:
        if r["expected"]!=meta: return "changed"
        name=r["name"]
        method=next(x for x in methods if x["name"]==name)
        answer=invoke(mod,method,functions[name],r["args"])
    if bridge!=runtime(r["bridge"],files): return "changed"
    return {"meta":meta,"answer":answer}

try:
    raw=sys.stdin.buffer.read(786433)
    ensure(len(raw)<=786432)
    result=main(json.loads(raw))
    sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode())
except BaseException:
    sys.exit(1)
`
