import json, os, uuid, re, runpy, sys, time, socket, secrets, subprocess, urllib.request, hashlib
from pathlib import Path
from contextlib import contextmanager

here=Path(__file__).resolve().parent
root=Path.cwd()
assert (root/"deploy/tests/worker-stack-smoke.py").exists()
sys.path[:0]=[str(root/"deploy/tests"),str(root/"deploy")]
smoke=runpy.run_path("deploy/tests/chrome-playback-smoke.py")
worker=runpy.run_path("deploy/tests/worker-stack-smoke.py")
cmd=smoke["command"]
samples=here/"samples"
evidence=here/"evidence"
evidence.mkdir(exist_ok=True)
cloud=os.environ.get("GITHUB_ACTIONS")=="true"
urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))

@contextmanager
def stack():
    name="yuume-9d-lab-"+secrets.token_hex(6)
    assert not smoke["project_resources"](name)
    with socket.socket() as soc:
        soc.bind(("127.0.0.1",0))
        port=soc.getsockname()[1]
    env=smoke["environment"](port)
    env.update(JWT_ACCESS_TOKEN_TTL_MINUTES="15",NEWMAN_ADMIN_EMAIL=name+"@example.test",
               NEWMAN_ADMIN_PASSWORD="Lab-"+secrets.token_urlsafe(26))
    empty=here/"empty.env"
    empty.touch(exist_ok=True)
    assert not empty.stat().st_size
    comp=["docker","compose","--env-file",str(empty),"-p",name,"-f","deploy/docker-compose.yml"]
    if cloud:
        assert os.environ["GITHUB_REF"]=="refs/heads/test/248-renderer-lab"
        cmd(comp+["build",*smoke["SERVICES"]],"test builds",env=env,timeout=1200)
        os.environ["LAB_WORKER_IMAGE"]=name+"-worker"
        subprocess.run([sys.executable,"-B",str(here/"fixtures.py")],check=True,timeout=240)
    assert not smoke["project_resources"](name)
    print("Isolated project",name,flush=True)
    try:
        up=cmd(comp+["up","-d","--wait","--wait-timeout","240","--no-build"]+([] if cloud else ["--pull","never"]),
               "start",env=env,timeout=320,check=False)
        if up.returncode:
            print("Compose exit",up.returncode)
            for line in up.stderr.splitlines()[-8:]:
                if re.fullmatch(r"[\w .:=-]*",line) and name in line:
                    print(line[:120])
                else:
                    print([x for x in ("failed","permission","bind","mount","port","denied","health","exit","manifest","pull","timeout","network","start","image") if x in line.lower()])
            state=cmd(comp+["ps","-a","--format","{{.Service}} {{.State}} {{.ExitCode}} {{.Health}}"],"state",env=env,check=False)
            print(state.stdout)
            print([k for k in ("pool overlaps","unhealthy","No such image","not found","port is already allocated","didn't complete successfully") if k.lower() in up.stderr.lower()])
            raise RuntimeError("Test startup failed")
        url="http://127.0.0.1:"+str(port)
        s=worker["Stack"](name,url)
        helper={k:v for k,v in env.items() if k.lower()!="no_proxy"}
        helper["no_proxy"]="*"
        cmd([sys.executable,"-B","deploy/tests/newman-catalog-admin.py","--project",name,"--base-url",url],
            "synthetic admin",env=helper)
        login=dict(email=env["NEWMAN_ADMIN_EMAIL"],password=env["NEWMAN_ADMIN_PASSWORD"])
        token=api(s,None,"auth/login",login)["accessToken"]
        yield s,token,lambda:api(s,None,"auth/login",login)["accessToken"]
    finally:
        assert re.fullmatch("yuume-9d-lab-[a-f0-9]{12}",name)
        cmd(comp+["down","--volumes","--timeout","25"],"remove disposable project",env=env,timeout=165)
        assert not smoke["project_resources"](name)
        print("Zero remaining Compose resources",name,flush=True)

def api(s,t,path,payload=None,method=None):
    status,result=s.request("/api/v1/"+path,t,json.dumps(payload).encode() if payload is not None else None,
                            "application/json" if payload is not None else None,method=method)
    if status not in (200,201,202):
        code=(result or {}).get("code","")
        raise RuntimeError("Fixture API "+path.split("/")[-1]+" "+str(status)+" "+(code if re.fullmatch("[A-Z_]{1,50}",code) else ""))
    return result

def binding(s,t,base):
    snap=api(s,t,base+"/subtitles")
    return dict({key:snap[key] for key in ("titleId","episodeId","ordinal","attempt","setRevision","reviewRevision")},
                expectedActivationGeneration=snap["activationGeneration"])

def sidecar(s,t,base,signs):
    meta=dict(binding(s,t,base),language="vi",label="Chữ" if signs else "Thoại",default=not signs,forced=signs,
              sourceFormat="VTT",rightsNote="Self-authored synthetic lab")
    content=(samples/("signs.vtt" if signs else "voice.vtt")).read_text(encoding="utf8")
    body=('--testpart\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n'+json.dumps(meta)
          +'\r\n--testpart\r\nContent-Disposition: form-data; name="file"; filename="vi.vtt"\r\n\r\n'
          +content+'\r\n--testpart--\r\n')
    status,data=s.request("/api/v1/"+base+"/subtitles",t,body.encode(),"multipart/form-data; boundary=testpart")
    assert status==201,("Generated VTT",status)

def create(s,t,hard=False):
    genre=api(s,t,"admin/genres",{"name":"Hard" if hard else "Overlay"})
    title=api(s,t,"admin/titles",dict(title="Mẫu chữ "+str(int(hard)),slug="lab-"+str(int(hard)),description="Synthetic",
              releaseYear=2026,contentType="MOVIE",maturityRating="T13",genreIds=[genre["id"]],people=[],status="DRAFT"))
    eid=str(uuid.UUID(title["episode"]["id"]))
    fname="hard.mp4" if hard else "source.mkv"
    mtype,data=worker["multipart"]("file",fname,"video/mp4" if hard else "video/x-matroska",(samples/fname).read_bytes())
    s.wait_for_upload_admission()
    status,upload=s.request("/api/v1/admin/episodes/"+eid+"/video",t,data,mtype,timeout=120)
    assert status==202,("upload",status)
    aid=str(uuid.UUID(upload["videoAssetId"]))
    smoke["wait_for_ready"](s,aid)
    base="admin/video-assets/"+aid
    pre=api(s,t,base+"/preview")
    assert pre["episodeId"]==eid
    attempt=int(pre["attempt"])
    prefix=f"video-assets/{aid}/attempt-{attempt}/"
    assert s.sql(f"select hls_master_object_key from video_assets where id='{aid}'")==prefix+"master.m3u8"
    sup=None
    if not hard:
        streams=json.loads(s.sql(f"select source_streams from video_assets where id='{aid}'"))
        assert any("PRESERVED" in str(x) and "hdmv_pgs_subtitle" in str(x) for x in streams)
        get=['docker','exec',s.minio,'sh','-c',
             'printf "%s\\n%s\\n" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set lab http://127.0.0.1:9000 >/dev/null 2>&1 && mc cat "lab/vod-hls/$1"','sh',prefix+"sidecars/pgs-2.sup"]
        sup=cmd(get,"read only the generated test SUP",binary=True).stdout
        assert sup.startswith(b"PG") and 0<len(sup)<256*1024
        assert s.raw_request("/hls/video-assets/"+aid+"/sidecars/pgs-2.sup",t)[0] in (400,403,404)
        print("Exact attempt SUP",len(sup),hashlib.sha256(sup).hexdigest(),flush=True)
        sidecar(s,t,base,False)
        sidecar(s,t,base,True)
    current=binding(s,t,base)
    decision=dict(current,decision="APPROVE",mode="HARD" if hard else "SIDECAR",
                  rightsReference="Synthetic fixtures only",cutIdentity=aid,qaScope="Generated 24 second test only",
                  sourceMethods=["EXISTING"],flagDispositions=[],hardsubConfirmed=hard,
                  samples=[dict(startMs=ms,endMs=ms+400,disposition="Synthetic reference interval") for ms in (1000,11000,21000)],
                  checks=[dict(point=key,sampleIndex=i) for i,key in enumerate(("START","MIDDLE","END"))]
                         +[dict(point=key,notApplicableReason="Generated fixture without credits") for key in ("AFTER_OP","AFTER_ED")])
    assert api(s,t,base+"/vietsub-review",decision,"PUT")["status"]=="APPROVED"
    worker["activate_clip"](s,t,eid,aid)
    worker["publish_fixture"](s,t,title["id"])
    info=api(s,t,"episodes/"+eid+"/playback")
    assert info["videoAssetId"]==aid and info["vietsubMode"]==decision["mode"]
    master=info["hlsManifestUrl"]
    assert s.raw_request(master)[0]==401
    status,h,playlist=s.raw_request(master,t)
    assert status==200 and h.get("Cache-Control")=="no-store" and b"#EXT-X-ENDLIST" in playlist
    segments=[line for line in playlist.decode().splitlines() if line and not line.startswith("#")]
    hashes={}
    for uri in segments:
        assert re.fullmatch("segments/[a-zA-Z0-9._-]+[.]ts",uri)
        code,h,b=s.raw_request(master.removesuffix("master.m3u8")+uri,t)
        assert code==200 and h.get("Cache-Control")=="no-store" and len(b)>188 and b[0]==71
        hashes[uri]=hashlib.sha256(b).hexdigest()
    assert len(hashes)>1
    if sup:
        assert s.raw_request("/hls/video-assets/"+aid+"/sidecars/pgs-2.sup",t)[0] in (400,403,404)
    report=dict(fixture=fname,asset=aid,episode=eid,attempt=attempt,generation=info["activationGeneration"],
                mode=info["vietsubMode"],segments=hashes,manifest=hashlib.sha256(playlist).hexdigest(),
                sup=hashlib.sha256(sup).hexdigest() if sup else None,bytes=len(sup or b''),
                sameSupAsLocalDemux=(sup==(samples/"demux.sup").read_bytes()) if sup else None)
    (evidence/(fname+".json")).write_text(json.dumps(report,indent=2))
    print("HLS authenticated",fname,len(hashes),report["sameSupAsLocalDemux"],flush=True)
    return info,sup

if __name__=="__main__":
    assert cloud and os.environ["GITHUB_REF"]=="refs/heads/test/248-renderer-lab"
    with stack() as (s,t,signin):
        first,sup=create(s,t)
        second,_=create(s,t,True)
        if cloud:
            from bridge import run
            run(s,t,first,second,sup,signin)
