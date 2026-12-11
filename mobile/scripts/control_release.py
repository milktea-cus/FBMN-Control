#!/usr/bin/env python3
"""Control-only production signing and publication. No Gradle/dependency build in privileged job."""
import base64
import datetime
import hashlib
import http.client
import json
import os
import pathlib
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
import urllib.error
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
REPO = "milktea-cus/FBMN-Control"
ORIGIN = "https://fbmn-control-release.milktea-cus.workers.dev"
PACKAGE = "vn.fbmn.control"
ALIAS = "fbmn-control"
MAX_APK = 100 * 1024 * 1024
MAX_ZIP = MAX_APK + 2 * 1024 * 1024
BUILD_TOOLS = "36.0.0"
HASH = re.compile(r"[a-f0-9]{64}")

def need(ok, code):
    if not ok:
        raise ValueError(code)

def digest(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def version():
    m = re.search(r"(?m)^version:\s*([0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9.-]+)?)\+([0-9]+)\s*$",
                  (ROOT/"pubspec.yaml").read_text())
    need(m and len(m[1]) <= 64 and 0 < int(m[2]) <= 2100000000, "invalid_version")
    return m[1], int(m[2])

def tools():
    path = pathlib.Path(os.environ["ANDROID_HOME"])/"build-tools"/BUILD_TOOLS
    need(all((path/x).is_file() for x in ("aapt","apksigner","zipalign")), "pinned_build_tools_missing")
    return path

def child_env():
    return {k:v for k,v in os.environ.items() if k not in
            ("GH_TOKEN","GITHUB_TOKEN","ACTIONS_ID_TOKEN_REQUEST_URL",
             "ACTIONS_ID_TOKEN_REQUEST_TOKEN","FBMN_POLICY_READ_TOKEN")}

def run(args, env=None, capture=True):
    return subprocess.run([str(x) for x in args], env=env or child_env(), check=True,
                          stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=180).stdout

def verify_candidate(apk):
    need(apk.is_file() and 0 < apk.stat().st_size <= MAX_APK, "candidate_size")
    name, code = version()
    info=run([tools()/"aapt","dump","badging",apk]).decode("utf-8")
    match=re.search(r"(?m)^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'",info)
    minimum=re.search(r"(?m)^sdkVersion:'([0-9]+)'$",info)
    need(match and match.groups()==(PACKAGE,str(code),name) and minimum and int(minimum[1])>=23
         and "application-debuggable" not in info, "candidate_identity")
    permissions=run([tools()/"aapt","dump","permissions",apk]).decode("utf-8")
    need("android.permission.REQUEST_INSTALL_PACKAGES" in permissions and
         not re.search(r"ACCESS_FINE_LOCATION|ACCESS_COARSE_LOCATION|CAMERA|POST_NOTIFICATIONS",permissions),
         "candidate_permissions")
    return name,code

def verified_signer(output):
    counts=re.findall(r"(?m)^Number of signers: ([0-9]+)[ \t]*\r?$",output)
    hashes=re.findall(r"(?m)^Signer #([0-9]+) certificate SHA-256 digest: ([0-9a-fA-F]{64})[ \t]*\r?$",output)
    need(counts==["1"] and len(hashes)==1 and hashes[0][0]=="1","apk_signer_invalid")
    return hashes[0][1].lower()

def fingerprint(path,password):
    env=child_env()
    env["FBMN_KEY_PASSWORD"]=password
    cert=run(["keytool","-exportcert","-alias",ALIAS,"-keystore",path,"-storetype","PKCS12",
              "-storepass:env","FBMN_KEY_PASSWORD"],env)
    return hashlib.sha256(cert).hexdigest()

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None

OPENER=urllib.request.build_opener(NoRedirect())

def json_get(url, headers, limit=4*1024*1024):
    with OPENER.open(urllib.request.Request(url,headers=headers),timeout=30) as r:
        raw=r.read(limit+1)
        need(len(raw)<=limit,"oversized_response")
        return json.loads(raw)

def github(path):
    return json_get("https://api.github.com/repos/"+REPO+path,
                    {"Authorization":"Bearer "+os.environ["GH_TOKEN"],
                     "Accept":"application/vnd.github+json"})

def check_main():
    sha=os.environ["GITHUB_SHA"]
    need(re.fullmatch(r"[a-f0-9]{40}",sha) and github("/branches/main")["commit"]["sha"]==sha,"main_advanced")
    data=github("/actions/runs?event=push&head_sha="+sha+"&per_page=100")
    result=[]
    for name in ("FBMN Control CI","Order-Control integration"):
        matches=[x for x in data["workflow_runs"] if x["name"]==name and x["head_sha"]==sha and
                 x["event"]=="push" and x["head_branch"]=="main"]
        need(matches,"main_ci_not_green")
        run=max(matches,key=lambda r:r["id"])
        need(run["status"]=="completed" and run["conclusion"]=="success"
             and run["repository"]["id"]==1489891113 and run["head_repository"]["id"]==1489891113,
             "main_ci_not_green")
        result.append(run)
    need(result[0]["path"]==".github/workflows/ci.yml","ci_workflow_mismatch")
    return result[0]

def candidate_artifact(run, jobs, artifacts, sha):
    need(jobs["total_count"]==len(jobs["jobs"]) and artifacts["total_count"]==len(artifacts["artifacts"]),
         "artifact_inventory_incomplete")
    found=[j for j in jobs["jobs"] if j["name"]=="android" and j["run_id"]==run["id"]
           and j["head_sha"]==sha and j["status"]=="completed" and j["conclusion"]=="success"
           and type(j["run_attempt"]) is int and 1<=j["run_attempt"]<=run["run_attempt"]
           and sum(s["name"]=="Retain exact tested unsigned Control APK" and s["conclusion"]=="success"
                   for s in j["steps"])==1]
    need(len(found)==1,"artifact_producer_mismatch")
    name="fbmn-control-unsigned-"+sha+"-"+str(found[0]["run_attempt"])
    matches=[a for a in artifacts["artifacts"] if a["name"]==name]
    need(len(matches)==1,"artifact_missing")
    a=matches[0]
    need(type(a["id"]) is int and a["id"]>0 and a["expired"] is False
         and re.fullmatch(r"sha256:[a-f0-9]{64}",a["digest"] or "")
         and 0<a["size_in_bytes"]<=MAX_ZIP,"artifact_metadata")
    return a

def storage_url(value):
    u=urllib.parse.urlsplit(value or "")
    need(u.scheme=="https" and u.hostname and not u.username and not u.password and
         u.port is None and not u.fragment,"artifact_redirect_invalid")
    return value

def fetch_candidate(directory):
    run=check_main()
    prefix="/actions/runs/"+str(run["id"])
    a=candidate_artifact(run,github(prefix+"/jobs?filter=latest&per_page=100"),
                         github(prefix+"/artifacts?per_page=100"),os.environ["GITHUB_SHA"])
    path="https://api.github.com/repos/"+REPO+"/actions/artifacts/"+str(a["id"])+"/zip"
    try:
        with OPENER.open(urllib.request.Request(path,headers={"Authorization":"Bearer "+os.environ["GH_TOKEN"]}),
                         timeout=30):
            raise ValueError("artifact_redirect_invalid")
    except urllib.error.HTTPError as ex:
        need(ex.code==302,"artifact_redirect_invalid")
        target=storage_url(ex.headers.get("Location"))
        ex.close()
    archive=directory/"candidate.zip"
    size=0
    with OPENER.open(urllib.request.Request(target),timeout=180) as r, archive.open("xb") as f:
        while chunk:=r.read(1024*1024):
            size+=len(chunk)
            need(size<=MAX_ZIP,"artifact_size")
            f.write(chunk)
    need("sha256:"+digest(archive)==a["digest"],"artifact_digest")
    candidate=directory/"candidate.apk"
    with zipfile.ZipFile(archive) as z:
        need(z.namelist()==["app-release.apk"],"artifact_entries")
        entry=z.getinfo("app-release.apk")
        need(0<entry.file_size<=MAX_APK,"artifact_size")
        with z.open(entry) as src,candidate.open("xb") as dst:
            shutil.copyfileobj(src,dst)
    verify_candidate(candidate)
    print("Verified exact main unsigned APK artifact "+str(a["id"]),flush=True)
    return candidate

def oidc(mode):
    u=urllib.parse.urlsplit(os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"])
    need(u.scheme=="https" and u.hostname and u.hostname.endswith(".actions.githubusercontent.com")
         and not u.username and not u.password and u.port is None and not u.fragment,"oidc_origin")
    query=urllib.parse.parse_qsl(u.query,keep_blank_values=True)
    query=[(k,v) for k,v in query if k!="audience"]
    query.append(("audience","fbmn-control-apk-v1:1489891113:"+mode))
    url=urllib.parse.urlunsplit((u.scheme,u.netloc,u.path,urllib.parse.urlencode(query),""))
    value=json_get(url,{"Authorization":"Bearer "+os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]},20000)["value"]
    need(isinstance(value,str) and len(value)<=11900 and re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+",value),"oidc_token")
    return value

def request(method,path,mode=None,body=None,file=None,download=None,expected=(200,),headers=None):
    need(path.startswith("/") and not path.startswith("//") and "?" not in path,"invalid_path")
    h={"Accept":"application/json","Accept-Encoding":"identity"}
    h.update(headers or {})
    if mode:
        h["Authorization"]="Bearer "+oidc(mode)
    if body is not None:
        body=json.dumps(body,separators=(",",":")).encode()
        h.update({"Content-Type":"application/json","Content-Length":str(len(body))})
    if file:
        h.update({"Content-Type":"application/vnd.android.package-archive","Content-Length":str(file.stat().st_size)})
    conn=http.client.HTTPSConnection(urllib.parse.urlsplit(ORIGIN).hostname,timeout=180)
    try:
        if file:
            with file.open("rb") as stream:
                conn.request(method,path,body=stream,headers=h)
        else:
            conn.request(method,path,body=body,headers=h)
        response=conn.getresponse()
        if response.status not in expected:
            # A bounded, allowlisted diagnostic helps debug OIDC without printing responses.
            stage=""
            if response.status==401:
                try:
                    raw=json.loads(response.read(4096))
                    s=raw.get("stage")
                    if isinstance(s,str) and re.fullmatch(r"(claim_[a-z_]+|jwks_[a-z_]+|signature|token_format|header|policy|key_import)",s):
                        stage=":"+s
                except Exception:
                    pass
            raise ValueError("worker_http_"+str(response.status)+stage)
        if download:
            count=0
            with download.open("xb") as dst:
                while chunk:=response.read(1024*1024):
                    count+=len(chunk)
                    need(count<=MAX_APK,"download_size")
                    dst.write(chunk)
            return response.status,count,dict(response.getheaders())
        raw=response.read(100001)
        need(len(raw)<=100000,"response_size")
        return response.status,json.loads(raw) if raw else None
    finally:
        conn.close()

def readiness(mode):
    _,r=request("GET","/internal/v1/verify",mode)
    need(r["ok"] is True and r["wrapKeysReady"] is True and r["mode"]==mode
         and r["sourceSha"]==os.environ["GITHUB_SHA"],"worker_policy_mismatch")
    if mode=="bootstrap":
        need(r["signerSha256"] is None,"bootstrap_signer_pinned")
    else:
        need(HASH.fullmatch(r["signerSha256"] or "") and r["signingInitialized"] is True and
             r["backupInitialized"] is True,"signing_not_ready")
    return r

def restore(data,directory):
    password=data["password"]
    signer=data["signerSha256"]
    need(re.fullmatch(r"[a-f0-9]{48}",password) and HASH.fullmatch(signer),"signing_format")
    raw=base64.b64decode(data["p12"],validate=True)
    need(0<len(raw)<=30000,"signing_size")
    path=directory/"signing.p12"
    path.write_bytes(raw)
    path.chmod(0o600)
    need(fingerprint(path,password)==signer,"signer_readback")
    return path,password,signer

def bootstrap(directory):
    readiness("bootstrap")
    status,data=request("GET","/internal/v1/control/signing","bootstrap",expected=(200,404))
    if status==404:
        need(data=={"error":"signing_missing"},"signing_missing_unverified")
        password=secrets.token_hex(24)
        path=directory/"initial.p12"
        env=child_env()
        env["FBMN_KEY_PASSWORD"]=password
        run(["keytool","-genkeypair","-alias",ALIAS,"-keyalg","RSA","-keysize","3072",
             "-sigalg","SHA256withRSA","-validity","10000","-dname","CN=FBMN Control, O=Futurebook Mien Nam, C=VN",
             "-keystore",path,"-storetype","PKCS12","-storepass:env","FBMN_KEY_PASSWORD"],env)
        path.chmod(0o600)
        signer=fingerprint(path,password)
        _,r=request("PUT","/internal/v1/control/signing","bootstrap",body={
            "p12":base64.b64encode(path.read_bytes()).decode(),"password":password,"signerSha256":signer},expected=(201,))
        need(r["signerSha256"]==signer,"bootstrap_fingerprint")
        _,data=request("GET","/internal/v1/control/signing","bootstrap")
        need(data["signerSha256"]==signer,"bootstrap_readback")
    _,_,signer=restore(data,directory)
    state=readiness("bootstrap")
    need(state["signingInitialized"] is True and state["backupInitialized"] is True,"signing_backup_missing")
    print("FBMN Control durable signer SHA-256: "+signer,flush=True)

def sign(candidate,key,password,signer,directory):
    aligned=directory/"aligned.apk"
    signed=directory/"fbmn-control.apk"
    t=tools()
    run([t/"zipalign","-f","-P","16","4",candidate,aligned])
    env=child_env()
    env["FBMN_APKSIGN_PASSWORD"]=password
    run([t/"apksigner","sign","--ks",key,"--ks-type","PKCS12","--ks-key-alias",ALIAS,
         "--ks-pass","env:FBMN_APKSIGN_PASSWORD","--key-pass","env:FBMN_APKSIGN_PASSWORD",
         "--debuggable-apk-permitted","false","--out",signed,aligned],env)
    verify_candidate(signed)
    actual=verified_signer(run([t/"apksigner","verify","--verbose","--print-certs",signed]).decode())
    need(actual==signer,"apk_signer_mismatch")
    return signed

def verify_signed(apk, signer):
    verify_candidate(apk)
    actual=verified_signer(run([tools()/"apksigner","verify","--verbose","--print-certs",apk]).decode())
    need(actual==signer,"apk_signer_mismatch")

def manifest_fields(name,code,signer,size,sha):
    return {"schema":1,"app":"control","channel":"control","packageName":PACKAGE,
            "versionCode":code,"versionName":name,"minSupportedVersionCode":1,"size":size,"sha256":sha,
            "signerSha256":signer,"objectKey":"control/releases/"+str(code)+"/fbmn-control.apk",
            "notes":"FBMN Control "+name}

def exact_manifest(value, stable):
    need(isinstance(value,dict) and set(value)==set(stable)|{"releasedAt"}
         and all(value[k]==v for k,v in stable.items())
         and isinstance(value["releasedAt"],str)
         and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z",value["releasedAt"]),
         "manifest_readback")
    return value

def verify_download(path,mode,headers,apk,directory,label):
    # Check the exact immutable bytes and range before exposing a new release,
    # and repeat through the public route after the latest pointer commits.
    size,sha=apk.stat().st_size,digest(apk)
    downloaded=directory/(label+".apk")
    _,count,_=request("GET",path,mode,headers=headers,download=downloaded)
    need(count==size and digest(downloaded)==sha,"download_digest")
    ranged=directory/(label+"-range.bin")
    end=min(1023,size-1)
    _,n,h=request("GET",path,mode,headers={**headers,"Range":"bytes=0-"+str(end)},download=ranged,expected=(206,))
    response_headers={k.lower():v for k,v in h.items()}
    with apk.open("rb") as stream:
        need(n==end+1 and ranged.read_bytes()==stream.read(end+1)
             and response_headers.get("content-range")=="bytes 0-"+str(end)+"/"+str(size),"download_range")
    return downloaded

def publish(directory):
    state=readiness("publish")
    candidate=fetch_candidate(directory)
    name,code=verify_candidate(candidate)
    signer=state["signerSha256"]
    candidate_headers={"X-Candidate-SHA256":digest(candidate)}
    prefix="/internal/v1/control/releases/"+str(code)
    _,observed=request("GET",prefix+"/state","publish",headers=candidate_headers)
    phase=observed.get("status")
    need(phase in ("missing","staged","recorded","published"),"invalid_release_state")
    if phase=="missing":
        # Access signing material only if there is no existing immutable APK.
        _,data=request("GET","/internal/v1/control/signing","publish")
        key,password,restored=restore(data,directory)
        need(restored==signer,"protected_signer_mismatch")
        apk=sign(candidate,key,password,signer,directory)
        size,sha=apk.stat().st_size,digest(apk)
        check_main()
        readiness("publish")
        _,receipt=request("PUT",prefix+"/apk","publish",file=apk,
                          headers={**candidate_headers,"X-APK-SHA256":sha},expected=(200,201))
        need(receipt["size"]==size and receipt["sha256"]==sha,"stage_receipt")
    else:
        # Never re-sign an already staged or published version. Recover the
        # exact object bound to the candidate digest, then verify its APK.
        size,sha=observed["size"],observed["sha256"]
        need(type(size) is int and 0<size<=MAX_APK and HASH.fullmatch(sha or ""),"invalid_release_state")
        apk=directory/"recovered.apk"
        _,count,_=request("GET",prefix+"/apk","publish",headers=candidate_headers,download=apk)
        need(count==size and digest(apk)==sha,"staged_digest")
    verify_signed(apk,signer)
    stable=manifest_fields(name,code,signer,size,sha)
    if phase in ("recorded","published"):
        m=exact_manifest(observed["manifest"],stable)
    else:
        m={**stable,"releasedAt":datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")}
    if phase!="published":
        # A failed pre-public check keeps latest unchanged. A failure after CAS
        # is an ambiguous publication result; fresh exact owner command recovers.
        staged=verify_download(prefix+"/apk","publish",candidate_headers,apk,directory,"staged")
        verify_signed(staged,signer)
        check_main()
        readiness("publish")
        _,promoted=request("POST",prefix+"/promote","publish",body=m,headers=candidate_headers)
        m=exact_manifest(promoted,stable)
        print("FBMN Control latest pointer committed; verifying public delivery",flush=True)
    else:
        print("FBMN Control existing publication found; read-only verification",flush=True)
    _,public=request("GET","/v1/apps/control/latest")
    need(public=={**m,"downloadUrl":"/v1/apps/control/download/"+str(code)+".apk"},"public_manifest")
    downloaded=verify_download(public["downloadUrl"],None,{},apk,directory,"public")
    verify_signed(downloaded,signer)
    print("FBMN Control APK live "+json.dumps({"sourceSha":os.environ["GITHUB_SHA"],"versionCode":code,
          "versionName":name,"packageName":PACKAGE,"sha256":sha,"signerSha256":signer,
          "size":size,"installUrl":ORIGIN+"/v1/apps/control/install.apk"}),flush=True)

def main():
    if sys.argv[1:2]==["verify-candidate"] and len(sys.argv)==3:
        verify_candidate(pathlib.Path(sys.argv[2]))
        print("FBMN Control release candidate verified (not published)")
        return
    need(sys.argv[1:]==["production"],"invalid_command")
    sha=os.environ["GITHUB_SHA"]
    event=json.loads(pathlib.Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    proof=json.loads((pathlib.Path(os.environ["RUNNER_TEMP"])/"fbmn-first-schema-policy.json").read_text())
    need(os.environ.get("GITHUB_REPOSITORY")==REPO and os.environ.get("GITHUB_REF")=="refs/heads/main"
         and os.environ.get("GITHUB_EVENT_NAME")=="issue_comment" and os.environ.get("GITHUB_RUN_ATTEMPT")=="1"
         and os.environ.get("GITHUB_ACTOR_ID")=="301684921" and proof["instance"]=="fbmn-control"
         and proof["sourceSha"]==sha and proof["productionAuthorized"] is False,"untrusted_context")
    mode=next((x for x in ("bootstrap","publish") if event["comment"]["body"]=="/apk "+x+" control "+sha
               and proof["operation"]=="apk-"+x),None)
    need(mode,"invalid_command")
    check_main()
    with tempfile.TemporaryDirectory(prefix="fbmn-control-release-") as temp:
        (bootstrap if mode=="bootstrap" else publish)(pathlib.Path(temp))

if __name__=="__main__":
    try:
        main()
    except Exception as error:
        # Only fixed validation codes or safe HTTP diagnostics; never print
        # provider bodies, URLs, subprocess output, key paths, passwords or JWTs.
        code=str(error) if type(error) is ValueError and re.fullmatch(r"[a-z][a-z0-9_]{0,80}(?::(?:claim_[a-z_]+|jwks_[a-z_]+|signature|token_format|header|policy|key_import))?",str(error)) else "provider_or_build_failed"
        raise SystemExit("FBMN Control release refused: "+code) from None
