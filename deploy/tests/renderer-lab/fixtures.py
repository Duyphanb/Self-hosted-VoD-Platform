"""Original test picture with a test tone and original Vietnamese typography.
No external inputs except FFmpeg and DejaVu Sans in the pinned local test worker image.
Run from the lab directory, outside the product tree.
"""
import hashlib, json, os, struct, subprocess
from pathlib import Path
from functools import lru_cache

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "samples"
OUT.mkdir(exist_ok=True)
IMAGE = os.environ["LAB_WORKER_IMAGE"]
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
base = ["docker","run","--rm","--pull=never","--network=none","--read-only","--cap-drop=ALL",
        "--security-opt=no-new-privileges","--memory=640m","--cpus=2","--pids-limit=64",
        "--tmpfs","/tmp:rw,nosuid,nodev,noexec,size=16m","--mount",f"type=bind,src={OUT},dst=/lab",
        "-w","/lab","-e","HOME=/tmp","--entrypoint"]
if hasattr(os, "getuid"):
    assert os.getuid() != 0
    base[-1:-1] = ["--user",f"{os.getuid()}:{os.getgid()}"]
def tool(cmd,*args):
    return subprocess.run([*base,"/usr/bin/"+cmd,IMAGE,*args],stdout=subprocess.PIPE,check=True,timeout=120).stdout

def ff(*args):
    return tool("ffmpeg","-hide_banner","-loglevel","error","-nostdin","-y","-filter_threads","1","-filter_complex_threads","1",*args)

def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def write(name,data): (OUT/name).write_text(data,encoding="utf-8",newline="\n")
def clock(ms,ass=False):
    m,s=divmod(ms,60000)
    return f"0:{m:02d}:{s//1000:02d}.{s%1000//10:02d}" if ass else f"00:{m:02d}:{s//1000:02d}.{s%1000:03d}"

# All time is on the same half-open presentation clock.
scenes = [
    (0,2750,"Kìa, thuyền đã về bến!","BẾN SỐ 7"),
    (3000,5700,"Giữ vé nhé, đừng để ướt.","Lối vào →"),
    (6000,9750,"Mình đợi ở dưới mái hiên.","ĐỔI GIỜ"),
    (10000,13800,"Gió thổi, mưa rơi, trời lại sáng.","Chuyến cuối"),
    (15000,18750,"Ở đây có ghế trống.","Tầng trệt"),
    (20000,23500,"Hẹn gặp lại buổi chiều!","HẾT CA"),
]
header = """[Script Info]
Title: Bến số 7
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Voice,DejaVu Sans,48,&H00FFFFFF,&H008CE8FA,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,0,2,35,35,60,1
Style: Sign,DejaVu Sans,36,&H0065DFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,8,0,0,50,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
def typography():
    for k,name in enumerate(("voice","signs")):
        vtt="WEBVTT\n\n"
        for start,end,*t in scenes:
            vtt+=f"{clock(start)} --> {clock(end)}\n{t[k]}\n\n"
        write(name+".vtt",vtt)
    script=header
    for i,(start,end,voice,sign) in enumerate(scenes):
        def line(layer,style,t):
            return f"Dialogue: {layer},{clock(start,True)},{clock(end,True)},{style},,0,0,0,,{t}\n"
        if i==3: voice=" ".join(r"{\kf40}"+word for word in voice.split())
        script+=line(2,"Voice",voice)
        script+=line(1,"Sign",(r"{\move(270,60,950,60)}" if i==2 else r"{\pos(640,60)}")+sign)
        if i==3:
            for j in range(10):
                x,y=125+235*(j%5),240+115*(j//5)
                script+=line(0,"Sign",r"{\move("+f"{x},{y},{x+50},{y+25}"+r")\frz-7\blur0.5\fad(120,120)}"+f"Vé {j+1}")
    write("test.ass",script)
    meta=";FFMETADATA1\n"
    for i,(a,b,_,sign) in enumerate(scenes):
        meta+=f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={a}\nEND={b}\ntitle={sign}\n"
    write("timing.ffmeta",meta)

def be(fmt,*args):return struct.pack(">"+fmt,*args)
def segment(ms,typ,data=b""):
    return b"PG"+be("IIBH",ms*90,0,typ,len(data))+data

@lru_cache(maxsize=20)
def bitmap(file,width,height,size):
    graph=(f"color=black:s={width}x{height}:r=1:d=1,format=gray,drawtext=fontfile={FONT}:"
           f"textfile={file}:fontcolor=white:fontsize={size}:x=(w-text_w)/2:y=(h-text_h)/2")
    raw=ff("-f","lavfi","-i",graph,"-frames:v","1","-pix_fmt","gray","-f","rawvideo","pipe:1")
    assert len(raw)==width*height and max(raw)>225
    # PGS RLE, opaque dark backing and antialiased glyphs.
    buf=bytearray()
    for i in range(height):
        line=[min(15,p//16)+1 for p in raw[i*width:(i+1)*width]]
        j=0
        while j<width:
            k=j+1
            while k<width and line[k]==line[j]: k+=1
            n=k-j
            if n<=3: buf.extend([line[j]]*n)
            elif n<64: buf.extend((0,128+n,line[j]))
            else: buf.extend((0,192+(n>>8),n&255,line[j]))
            j=k
        buf.extend((0,0))
    return be("HH",width,height)+bytes(buf)

def pgs():
    buf=bytearray()
    seq=0
    for i,(start,end,voice,sign) in enumerate(scenes):
        regions=[(120,565,1040,88,40,voice),(420,46,440,76,32,sign)]
        if i==3:
            regions[1]=(65,45,1150,145,32,"Chuyến cuối   •   Vé 1   Vé 2   Vé 3   Vé 4   Vé 5\nVé 6   Vé 7   Vé 8   Vé 9   Vé 10")
        # Two windows and at most two presentation objects per display set.
        windows=be("B",2)+be("BHHHH",0,120,565,1040,88)+be("BHHHH",1,0,20,1280,445)
        for ms,palette in ([(start,0),(start+1500,1)] if i==2 else [(start,0)]):
            items=b"".join(be("HBBHH",j,min(j,1),0,x,y) for j,(x,y,*_) in enumerate(regions))
            buf+=segment(ms,0x16,be("HHBHBBBB",1280,720,0x30,seq,0x80,0,0,len(regions))+items)
            buf+=segment(ms,0x17,windows)
            entries=b"".join(be("BBBBB",k+1,16+round(219*k/15),128 if not palette else 128-3*k,
                             128 if not palette else 128-5*k,255) for k in range(16))
            buf+=segment(ms,0x14,be("BB",0,palette)+entries)
            for j,(_,_,w,h,size,label) in enumerate(regions):
                txt=f"glyph-{i}-{j}.txt"
                write(txt,label)
                pixels=bitmap(txt,w,h,size)
                assert len(pixels)<65525
                buf+=segment(ms,0x15,be("HBB",j,palette,0xc0)+len(pixels).to_bytes(3,"big")+pixels)
            buf+=segment(ms,0x80)
            seq+=1
        buf+=segment(end,0x16,be("HHBHBBBB",1280,720,0x30,seq,0,0,0,0))+segment(end,0x80)
        seq+=1
    (OUT/"test.sup").write_bytes(buf)

def build():
    typography()
    font=tool("cat",FONT)
    assert hashlib.sha256(font).hexdigest()=="57f73e11f51999432bf7ab22ce55b6f945d5eca1bf824404cfa9ec2e3718c84e"
    (OUT/"DejaVuSans.ttf").write_bytes(font)
    (OUT/"FONT-NOTICE.txt").write_bytes(tool("cat","/usr/share/doc/fonts-dejavu-core/copyright"))
    print("Font verified, generating original SUP",flush=True)
    pgs()
    print("PGS source bytes",(OUT/"test.sup").stat().st_size,flush=True)
    picture="testsrc2=size=640x240:rate=24:duration=24,pad=1280:720:320:225:color=0x1a1d24"
    audio="sine=frequency=660:sample_rate=48000:duration=24"
    ff("-f","lavfi","-i",picture,"-f","lavfi","-i",audio,"-map","0:v","-map","1:a",
       "-c:v","libx264","-preset","veryfast","-crf","25","-g","48","-pix_fmt","yuv420p",
       "-threads","2","-c:a","aac","-b:a","96k","clear.mp4")
    ff("-i","clear.mp4","-i","test.sup","-i","voice.vtt","-i","test.ass","-f","ffmetadata","-i","timing.ffmeta",
       "-map","0:v","-map","0:a","-map","1:s","-map","2:s","-map","3:s","-map_chapters","4",
       "-c","copy","-c:s:1","srt","-metadata:s:s:0","language=vie","-metadata:s:s:1","language=vie","source.mkv")
    ff("-i","clear.mp4","-vf","ass=test.ass","-c:v","libx264","-preset","veryfast","-crf","23",
       "-g","48","-threads","2","-c:a","copy","hard.mp4")
    probe=json.loads(tool("ffprobe","-v","error","-show_entries",
        "stream=index,codec_name,start_time,width,height:chapter=start_time,end_time:chapter_tags=title",
        "-of","json","source.mkv"))
    print(probe,flush=True)
    assert [x['codec_name'] for x in probe['streams']]==['h264','aac','hdmv_pgs_subtitle','subrip','ass']
    assert len(probe['chapters'])==len(scenes)
    ff("-i","source.mkv","-map","0:s:0","-c","copy","demux.sup")
    ff("-threads","2","-i","clear.mp4","-i","demux.sup","-filter_complex",
       r"[0:v][1:s]overlay,select=eq(n\,24)+eq(n\,183)+eq(n\,270),scale=800:-2",
       "-frames:v","3","-fps_mode","passthrough","-threads","1","reference-%02d.png")
    files={f.name:{"size":f.stat().st_size,"sha256":sha(f)} for f in sorted(OUT.iterdir())
           if f.suffix in (".mp4",".mkv",".sup",".ass",".vtt",".ffmeta",".ttf") or f.name.startswith("reference-") or f.name=="FONT-NOTICE.txt"}
    write("manifest.json",json.dumps(dict(image=IMAGE,scenes=scenes,probe=probe,files=files),ensure_ascii=False,indent=2))
if __name__=="__main__":build()
