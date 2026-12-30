"""Isolated HAProxy routing regression test. Requires Docker, no live lab."""
import contextlib
import pathlib
import subprocess
import tempfile
import uuid

# The stub processes run with no external network. Only their health
# probes stall. An actual database freeze is a different failure.
STUB = r'''
import threading, time, urllib.request
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*args): pass
 def do_GET(self):
  try:self.respond()
  except (BrokenPipeError,ConnectionResetError):
   if self.server.server_port!=8008 and self.path!="/livez":raise
 def respond(self):
  if self.server.server_port==8008:
   if time.monotonic()<until: time.sleep(until-time.monotonic())
   if self.server.server_address[0]!=primary:
    self.send_error(503)
    return
  elif self.path=="/ready" and time.monotonic()<until:
   self.send_error(503)
   return
  self.send_response(200)
  self.end_headers()
  self.wfile.write(self.server.server_address[0].encode())
until=0
primary="127.0.0.2"
for addr in ["127.0.0.2","127.0.0.3","127.0.0.4"]:
 for port in [5432,8008,8080]:
  server=ThreadingHTTPServer((addr,port),Handler)
  threading.Thread(target=server.serve_forever,daemon=True).start()

def request(port):
 with urllib.request.urlopen("http://127.0.0.1:%d/"%port,timeout=.7) as r:
  return r.read().decode()

deadline=time.monotonic()+30
while True:
 try:
  if request(15432)==primary and request(18080):break
 except Exception:pass
 if time.monotonic()>deadline: raise RuntimeError("proxy startup failed")
 time.sleep(.1)
time.sleep(1.5)
until=time.monotonic()+8.47
count=0
while time.monotonic()<until:
 assert request(15432)==primary
 assert request(18080)
 count+=1
 time.sleep(.05)
print("8.47 s health probe stall:",count,"successful request pairs",flush=True)
primary="127.0.0.3"
time.sleep(2)
for _ in range(12): assert request(15432)==primary
print("Explicit role change: new writer selected",flush=True)
'''

def docker(*args):
    return subprocess.check_output(["docker",*args], text=True).strip()

if __name__ == "__main__":
    name="cardnet-probe-"+uuid.uuid4().hex[:10]
    with tempfile.TemporaryDirectory() as folder, contextlib.ExitStack() as stack:
        # Both proxies share only the throwaway loopback namespace.
        docker("run","--network","none","--name",name,"-d","--entrypoint","sleep","cardnet-patroni:wal16","90")
        stack.callback(docker,"rm","-f",name)
        for kind in ("haproxy","http"):
            cfg=pathlib.Path(__file__).with_name(kind+".cfg").read_text()
            for host,ip in zip(("pg1","pg2","pg3","app","app2","app3"),(2,3,4,2,3,4)):
                cfg=cfg.replace(" "+host+":", " 127.0.0."+str(ip)+":")
            cfg=cfg.replace("bind :5432","bind :15432").replace("bind :8080","bind :18080")
            path=pathlib.Path(folder)/(kind+".cfg")
            path.write_text(cfg)
            proxy=docker("run","--network","container:"+name,"-d","-v",str(path)+":/test.cfg:ro","haproxy:3.0-alpine","haproxy","-db","-f","/test.cfg")
            stack.callback(docker,"rm","-f",proxy)
        subprocess.run(["docker","exec",name,"python3","-c",STUB],check=True,timeout=52)
