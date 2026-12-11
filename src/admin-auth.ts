import {Fault,denied,invalid,object,exact,subject,email,string,checkedOrigin} from "./validation";
import {limitedJson,Limiter} from "./http";
import type {Actor} from "./registry";

export type AccountAction = "request-verification" | "verify-email" | "request-password-reset" | "reset-password";
type AuthPath = "/sign-in/email" | "/sign-out" | "/email-otp/send-verification-otp" | "/email-otp/verify-email" | "/email-otp/request-password-reset" | "/email-otp/reset-password";

export class AdminAuth {
  private readonly allowed:Map<string,string>;
  constructor(readonly provider:string,readonly origin:string,raw:unknown,readonly transport:typeof fetch=fetch){
    if(!/^https:\/\/[a-z0-9-]+\.neonauth\.[a-z0-9.-]+\.neon\.(tech|build)\/[a-zA-Z0-9_-]+\/auth$/.test(provider))throw invalid();
    checkedOrigin(new URL(provider).origin);checkedOrigin(origin);
    if(!Array.isArray(raw)||!raw.length||raw.length>20)throw invalid();
    this.allowed=new Map();
    for(const v of raw){const a=object(v);exact(a,["subject","email"]);const id=subject(a.subject),address=email(a.email);
      if(this.allowed.has(id)||[...this.allowed.values()].includes(address))throw invalid();this.allowed.set(id,address);}
  }
  private validToken(value:string){return value.length>0&&value.length<=2048&&/^[A-Za-z0-9._~%+=/-]+$/.test(value);}
  private async authAction(path:AuthPath,body:Record<string,unknown>,token?:string){
    try{return await this.transport(this.provider+path,{
      method:"POST",headers:{Origin:this.origin,Accept:"application/json","Content-Type":"application/json",
        ...(token?{Cookie:"__Secure-neon-auth.session_token="+token}:{})},
      body:JSON.stringify(body),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});
    }catch{throw new Fault(503,"auth_unavailable");}
  }
  private readonly loginLimits=new Limiter();
  private readonly accountLimits=new Limiter();
  async accountAction(action:AccountAction,raw:unknown){
    const b=object(raw);
    const send=action==="request-verification"||action==="request-password-reset";
    if(!send&&action!=="verify-email"&&action!=="reset-password")throw invalid();
    exact(b,send?["email"]:action==="verify-email"?["email","otp"]:["email","otp","password"]);
    const address=email(b.email);
    // Existing, explicitly provisioned accounts only. No signup, role grant,
    // passwordless login, caller-selected provider or callback URL is exposed.
    if(![...this.allowed.values()].includes(address))throw denied();
    if(!send&&(typeof b.otp!=="string"||!/^\d{6}$/.test(b.otp)))throw invalid();
    if(action==="reset-password"&&(typeof b.password!=="string"||b.password.length<8||b.password.length>128))throw invalid();
    this.accountLimits.check((send?"send:":"confirm:")+address,send?3:10);
    const path:AuthPath=action==="request-verification"?"/email-otp/send-verification-otp":
      action==="verify-email"?"/email-otp/verify-email":
      action==="request-password-reset"?"/email-otp/request-password-reset":"/email-otp/reset-password";
    const payload:Record<string,unknown>={email:address};
    if(action==="request-verification")payload.type="email-verification";
    if(!send)payload.otp=b.otp;
    if(action==="reset-password")payload.password=b.password;
    const r=await this.authAction(path,payload);
    if(!r.ok){
      await r.body?.cancel();
      if(r.status===429)throw new Fault(429,"rate_limited");
      if(r.status>=500||r.status<400||r.status===404)throw new Fault(503,"auth_unavailable");
      throw new Fault(400,"account_verification_failed");
    }
    try{
      const result=object(await limitedJson(r));
      if(result.success!==true&&result.status!==true)throw invalid();
    }catch{throw new Fault(503,"auth_unavailable");}
    // Never return provider cookies, tokens, user records, OTPs or passwords.
    // Completing account setup is not a session and grants no application role.
    return {ok:true};
  }
  async signIn(raw:unknown){
    const b=object(raw);exact(b,["email","password"]);
    const address=email(b.email);
    if(typeof b.password!=="string"||b.password.length<1||b.password.length>256)throw invalid();
    if(![...this.allowed.values()].includes(address))throw denied();
    this.loginLimits.check(address,10);
    const r=await this.authAction("/sign-in/email",{email:address,password:b.password});
    if(!r.ok){
      await r.body?.cancel();
      if(r.status===429)throw new Fault(429,"rate_limited");
      if(r.status>=500)throw new Fault(503,"auth_unavailable");
      throw denied();
    }
    const cookies=r.headers.getSetCookie().filter(x=>x.startsWith("__Secure-neon-auth.session_token="));
    const c=cookies[0]??"",value=c.split(";")[0]?.slice("__Secure-neon-auth.session_token=".length)??"";
    await r.body?.cancel();
    const expires=/;\s*Expires\s*=\s*([^;]+)/i.exec(c)?.[1];
    if(cookies.length!==1||!this.validToken(value)||/;\s*Max-Age\s*=\s*(?:0|-[0-9]+)\s*(?:;|$)/i.test(c)||
      (expires!==undefined&&(!Number.isFinite(Date.parse(expires))||Date.parse(expires)<=Date.now())))throw denied();
    // Only a fresh, allowlisted, verified session works; never bypass MFA.
    const actor=await this.verify(value,true);
    if(actor.email!==address)throw denied();
    return {sessionToken:value,actor};
  }
  async signOut(token:string|undefined){
    if(!token||!this.validToken(token))throw denied();
    const r=await this.authAction("/sign-out",{},token);
    await r.body?.cancel();
    if(!r.ok&&r.status!==401)throw new Fault(503,"auth_unavailable");
    return {ok:true};
  }
  async verify(token:string|undefined,write:boolean):Promise<Actor>{
    if(!token||token.length>2048||!/^[A-Za-z0-9._~%+=/-]+$/.test(token))throw denied();
    let response:Response;
    try{response=await this.transport(this.provider+"/get-session?disableCookieCache=true",{
      headers:{Cookie:"__Secure-neon-auth.session_token="+token,Origin:this.origin,Accept:"application/json"},
      redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});}catch{throw new Fault(503,"auth_unavailable");}
    if(response.status===401||response.status===403){await response.body?.cancel();throw denied();}
    if(!response.ok){await response.body?.cancel();throw new Fault(503,"auth_unavailable");}
    try{
      const raw=await limitedJson(response);
      if(raw===null)throw denied();
      const b=object(raw);if(b.user===null||b.session===null)throw denied();
      const u=object(b.user),s=object(b.session);
      const id=subject(u.id),address=email(typeof u.email==="string"?u.email.trim().toLowerCase():u.email);
      const exp=Date.parse(string(s.expiresAt,60)),created=Date.parse(string(s.createdAt,60)),now=Date.now();
      if(typeof u.emailVerified!=="boolean"||typeof s.userId!=="string"||!Number.isFinite(exp)||!Number.isFinite(created))throw invalid();
      if(u.emailVerified!==true||s.userId!==id||this.allowed.get(id)!==address||exp<=now)throw denied();
      if(write&&(created>now||created<now-300000))throw new Fault(403,"reauth_required");
      return {subject:id,email:address};
    }catch(e){
      if(e instanceof Fault&&(e.status===401||e.status===403))throw e;
      throw new Fault(503,"auth_unavailable");
    }
  }
}
