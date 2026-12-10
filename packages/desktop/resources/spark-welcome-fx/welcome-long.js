// v183 variant of welcome.js: a new build-up of P seconds (own shader + sound) plays first, then the approved clip plays unchanged at normal speed.
"use strict";
// Spark welcome animation. A full-screen vortex bends a picture of the desktop (held in memory only), the Spark
// yin-yang emerges from it, then the real Spark window forms. Local only: no network, no AI, no sign-in.
// Rule: the swirl angle only ever increases. Its speed eases to zero only after the app is fully shown.
(function () {
  var cv = document.getElementById("c"), tEl = document.getElementById("t");
  var gl = cv.getContext("webgl", { antialias: false, alpha: false, preserveDrawingBuffer: false });
  var bridge = window.sparkWelcome;
  function send(type, p) { try { bridge.send(type, p); } catch (e) { /* ignore */ } }
  if (!gl) { send("failed", { reason: "no webgl" }); return; }
  var cl = function (x, a, b) { return Math.max(a === undefined ? 0 : a, Math.min(b === undefined ? 1 : b, x)); };
  var EZ = function (x) { x = cl(x); return x * x * x * (x * (6 * x - 15) + 10); };
  var seg = function (t, a, b) { return EZ((t - a) / (b - a)); };
  var FS =
    "precision highp float;\n" +
    "uniform sampler2D dT,aT,art;\n" +
    "uniform vec2 res,artC;\n" +
    "uniform float sc,th,phi,u,s,er,artA,artAng,artR,fade,kend,bg,lite,blur,vp;\n" +
    "float vA(float Rm,float tau){float lag=Rm/700.*2.6;float x=max(tau-lag,.0001);return .034*pow(x,2.3)/(1.+pow(Rm/500.,1.5));}\n" +
    "float vW(float Rm,float tau){float lag=Rm/700.*2.6;float x=max(tau-lag,.0001);return .034*2.3*pow(x,1.3)/(1.+pow(Rm/500.,1.5));}\n" +
    "vec2 C;\n" +
    "float vX(float Rm,float vp,float s){float e=min(s,1.6);float h=e/16.;float acc=0.;for(int i=0;i<16;i++){float sg=(float(i)+.5)*h;float x=clamp((sg-.45)/1.1,0.,1.);acc+=vW(Rm,vp+sg)*(1.-x*x*(3.-2.*x))*h;}return acc;}\n" +
    "float seg1(float t,float a,float b){float x=clamp((t-a)/(b-a),0.,1.);return x*x*x*(x*(6.*x-15.)+10.);}\n" +
    "float ss1(float x){x=clamp(x,0.,1.);return x*x*(3.-2.*x);}\n" +
    "float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}\n" +
    "float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}\n" +
    "vec3 sm(sampler2D tx,vec2 P){float vm=clamp(min(min(P.x+20.*sc,res.x-1.-P.x+20.*sc),min(P.y+20.*sc,res.y-1.-P.y+20.*sc))/(40.*sc),0.,1.);vm=mix(1.,vm,kend);return mix(vec3(.015,.02,.04),texture2D(tx,clamp(P/res,0.,1.)).rgb,vm);}\n" +
    "// One tap of the warped desktop picture. The swirl angle is -(th*g + twist): both only ever grow, so everything keeps turning one way.\n" +
    "vec3 wtap(vec2 Pp,float off){\n" +
    " vec2 d0=Pp-C;float R=length(d0)+.001;float Rm=R/sc;float an=atan(d0.y,d0.x);\n" +
    " float v=clamp(u*2.2-1.2*Rm/1100.,0.,1.);float ev=v*v*(3.-2.*v);float w=1./(1.+pow(Rm/330.,1.6));float g=1./(1.+Rm/700.);\n" +
    " float ph=-(th*mix(g,1.,bg)+2.6*ev*w*kend)+off*ev*kend; ph-=vA(Rm,vp)+vX(Rm,vp,s);float rs=R*(1.+.62*ev*w*kend);\n" +
    " return sm(dT,C+rs*vec2(cos(an+ph),sin(an+ph)))*(1.-.4*ev*w*kend);\n" +
    "}\n" +
    "float lumAt(vec2 uv){return dot(texture2D(aT,clamp(uv,0.,1.)).rgb,vec3(.3,.55,.15));}\n" +
    "vec3 scene(vec2 P0){\n" +
    " float kick=(s>=1.95)?exp(-(s-1.95)*7.):0.;\n" +
    " float push=1.+.08*seg1(s,.4,1.95)-.08*seg1(s,1.95,3.4)+.012*kick;\n" +
    " vec2 shv=sc*vec2(14.*kick*sin(s*61.)+1.2*seg1(s,.5,1.9)*sin(s*23.),11.*kick*cos(s*53.)+1.*seg1(s,.5,1.9)*cos(s*19.));\n" +
    " vec2 P=C+(P0-C)/push+shv;\n" +
    " vec2 d0=P-C;float R=length(d0)+.001;float Rm=R/sc;float an=atan(d0.y,d0.x);\n" +
    " float v=clamp(u*2.2-1.2*Rm/1100.,0.,1.);float ev=v*v*(3.-2.*v);float w=1./(1.+pow(Rm/330.,1.6));float g=1./(1.+Rm/700.);\n" +
    " float sp0=min(.07*(1.+abs(th)*.1),.12);\n" +
    " vec3 c;\n" +
    " if(lite>.5){c=(wtap(P,-.5*sp0)+wtap(P,.5*sp0))*.5;}\n" +
    " else{c=(wtap(P,-.5*sp0)+wtap(P,-.1667*sp0)+wtap(P,.1667*sp0)+wtap(P,.5*sp0))*.25;\n" +
    "  float ca=.040*seg1(s,.4,1.4)*kend;float mk=clamp(ev*w*2.2,0.,1.);\n" +
    "  if(ca>.001){c.r=mix(c.r,wtap(C+d0*(1.+ca),0.).r,mk);c.b=mix(c.b,wtap(C+d0*(1.-ca),0.).b,mk);}}\n" +
    " float aE=u*kend;\n" +
    " float a1=pow(clamp(sin(3.*an+Rm/55.-th),0.,1.),6.)*exp(-pow(Rm/520.,2.))*.30;\n" +
    " float a3=pow(clamp(sin(2.*an+Rm/80.-th*.65),0.,1.),6.)*exp(-pow(Rm/680.,2.))*.24;\n" +
    " c+=aE*(vec3(.45,.6,1.)*a1+vec3(.4,.9,1.)*a3);\n" +
    " if(lite<.5){float a2=pow(clamp(sin(5.*an+Rm/38.-th*1.45),0.,1.),6.)*exp(-pow(Rm/600.,2.))*.18;c+=aE*vec3(.8,.55,1.)*a2;}\n" +
    " float q=an*6.3662+log(Rm)*9.-th*6.;float fq=fract(q);\n" +
    " float stl=pow(h(vec2(mod(floor(q),40.),1.3)),3.)*clamp(1.-abs(fq-.5)*7.,0.,1.)*exp(-pow(Rm/640.,2.))*clamp((Rm-30.)/120.,0.,1.);\n" +
    " c+=vec3(.65,.8,1.)*stl*u*kend*.4;\n" +
    " float life=seg1(s,.4,.9)*(1.-seg1(s,2.6,3.5))*kend;\n" +
    " if(life>.001){for(int L=0;L<2;L++){if(L==1&&lite>.5)break;float K=90.;float cc=(an-th*g+float(L)*.7)*K/6.2832;float ci=mod(floor(cc),K)+float(L)*100.;float fc=fract(cc);\n" +
    "  float r0=300.+h(vec2(ci,1.))*900.;float t0=h(vec2(ci,2.))*1.6+.2;float vv=.55+h(vec2(ci,3.))*.9;float bb=.4+h(vec2(ci,4.))*.6;float f0=.25+h(vec2(ci,5.))*.5;\n" +
    "  float sP=max(s-.35-t0*.5,0.)/1.7*vv;float rp=r0*exp(-1.53*sP*sP-.5*sP);float dr=Rm-rp;\n" +
    "  float tr=step(0.,dr)*clamp(1.-dr/38.,0.,1.);float lat=(fc-f0)*6.2832*R/K;\n" +
    "  float ln=exp(-pow(lat/(1.3*sc),2.))+.25*exp(-pow(lat/(4.*sc),2.));\n" +
    "  float fd=clamp((rp-14.)/60.,0.,1.)*life*bb*.45;vec3 pc=mix(vec3(.55,.7,1.),vec3(1.,.75,.9),h(vec2(ci,6.)));c+=pc*tr*ln*fd*1.6;}}\n" +
    " float pt=seg1(s,0.,.4)*(1.-seg1(s,2.6,3.2));float br=10.+34.*seg1(s,.2,1.6);\n" +
    " float pt0=1.-seg1(s,0.,.4);c+=vec3(.5,.65,1.)*exp(-pow(Rm/10.,2.))*1.1*pt0+vec3(1.)*exp(-pow(Rm/3.5,2.))*pt0;\n" +
    " c+=vec3(.5,.65,1.)*exp(-pow(Rm/br,2.))*1.1*pt+vec3(1.)*exp(-pow(Rm/3.5,2.))*pt+vec3(.35,.5,1.)*exp(-pow(Rm/160.,2.))*.35*pt*seg1(s,.4,1.4);\n" +
    " float rp_=seg1(s,.05,.85);float rf=1.-seg1(s,1.,1.6);\n" +
    " if(rp_>0.&&rf>0.){float aa=mod(atan(d0.x,-d0.y)+6.2832,6.2832);float Rr=44.+30.*seg1(s,.3,1.4);float dn=step(aa,rp_*6.2832)*rf;\n" +
    "  c+=dn*(vec3(.95,.97,1.)*exp(-pow((Rm-Rr)/1.2,2.))*.9+vec3(.5,.6,1.)*exp(-pow((Rm-Rr)/7.,2.))*.3);}\n" +
    " float Ro=40.+620.*seg1(s,.45,2.);\n" +
    " c+=vec3(.6,.75,1.)*exp(-pow((Rm-Ro)/5.,2.))*.30*aE+vec3(.85,.6,1.)*exp(-pow((Rm-Ro*.62)/9.,2.))*.16*aE;\n" +
    " // the logo: still at first, then turning with phi (starts at rest), dissolving into energy from 3.7 s\n" +
    " vec2 l=(P-artC);float dd=length(l)/artR;float dis=1.-seg1(s,3.7,5.5);\n" +
    " if(artA>.001){float ca=cos(-artAng),sa=sin(-artAng);vec2 rl=vec2(ca*l.x-sa*l.y,sa*l.x+ca*l.y);vec2 uv=rl/(2.*artR)+.5;\n" +
    "  float halo=exp(-pow(max(dd-1.,0.)*artR/(26.*sc),2.))*.4*er*dis;c+=vec3(.25,.32,.55)*halo;\n" +
    "  if(uv.x>0.&&uv.x<1.&&uv.y>0.&&uv.y<1.){float disc=clamp((artR-length(l))/1.4,0.,1.);float n=vn(P/(70.*sc))*.65+vn(P/(34.*sc))*.35;float ink=clamp((er*1.6-(dd+(n-.5)*.2))/.4,0.,1.);ink=ink*ink*(3.-2.*ink);\n" +
    "   float dsv=clamp(1.-(seg1(s,3.7,5.5)*1.8-n*.8),0.,1.);float lk=seg1(s,3.4,5.2);\n" +
    "   vec3 ac=texture2D(art,uv).rgb;ac=ac*(1.-.65*lk)+vec3(.55,.85,1.)*(.25+.9*dot(ac,vec3(.3333)))*.65*lk;\n" +
    "   c=mix(c,ac,disc*ink*artA*dsv);}}\n" +
    " float tg=seg1(s,2.5,2.9)*(1.-seg1(s,3.8,5.3));\n" +
    " if(tg>.001&&artA>.001){float r=length(l);float trR=artR*1.32+6.*sc;float b=atan(l.y,l.x)-(-phi+.4);float kf=floor(b/.785398+.5);float da=b-kf*.785398;float val=7.-mod(kf,8.);float T=0.,G=0.;\n" +
    "  for(int j=0;j<3;j++){float fj=float(j);float rj=trR+fj*9.*sc;float bit=mod(floor(val/pow(2.,2.-fj)),2.);float hf=(14.+3.*fj)*sc;float tl=abs(da*rj);\n" +
    "   float sg=(bit>.5)?step(tl,hf):step(.25*hf,tl)*step(tl,hf);T+=sg*exp(-pow((r-rj)/1.1,2.));G+=sg*exp(-pow((r-rj)/(5.*sc),2.));}\n" +
    "  c+=vec3(.9,.93,1.)*T*tg*.75+vec3(.4,.5,.9)*G*tg*.35;}\n" +
    " float sw=seg1(s,1.95,3.);\n" +
    " if(sw>0.&&sw<1.){float Rw=30.+980.*sw;float am=pow(1.-sw,1.5)*seg1(s,1.95,2.1);\n" +
    "  c+=vec3(.75,.85,1.)*exp(-pow((Rm-Rw)/(5.+14.*sw),2.))*am*.9+vec3(.4,.5,1.)*exp(-pow((Rm-Rw)/(20.+34.*sw),2.))*am*.5;}\n" +
    " // the outward portal opens slowly from a dot (3.4 to 5.6 s), one clean set of arms\n" +
    " float po=seg1(s,3.4,5.6);\n" +
    " if(po>0.){float fo=1.-seg1(s,6.,7.);float Rop=1600.*(po*po*(3.-2.*po))+.001;\n" +
    "  float c1=cos(3.*(an-th)+Rm*.011);float c2=cos(2.*(an-th)-Rm*.011);\n" +
    "  float e1=pow(clamp((c1-.55)/.4,0.,1.),3.)*clamp((Rop-Rm)/90.,0.,1.)*exp(-pow(Rm/1100.,2.))*fo*.55;\n" +
    "  float e2=pow(clamp((c2-.55)/.4,0.,1.),3.)*clamp((Rop-Rm)/90.,0.,1.)*exp(-pow(Rm/1100.,2.))*fo*.35;\n" +
    "  c+=e1*vec3(.55,.8,1.)*1.2+e2*vec3(.8,.55,1.)*1.2;\n" +
    "  c+=exp(-pow((Rm-Rop)/(6.+10.*po),2.))*pow(1.-po,1.2)*vec3(.8,.9,1.)*.7;}\n" +
    " // energy leaks out of the logo and becomes the app: a bent, swirled window that settles rigid and upright only at the end\n" +
    " float pp=seg1(s,3.6,6.95);\n" +
    " if(pp>0.){\n" +
    "  float sc2=.55+.45*ss1(pp);float bw=pow(1.-seg1(s,4.6,6.9),1.5);float pitch=.022*bw*bw;float aa=phi-pitch*Rm;\n" +
    "  vec2 dm=(P-C)/sc;float cs=cos(aa),sn=sin(aa);vec2 rq=vec2(cs*dm.x+sn*dm.y,-sn*dm.x+cs*dm.y);vec2 pq=rq/sc2;vec2 p0=pq;\n" +
    "  pq.x=p0.x+bw*(120.*sin(p0.y/210.+1.3)+70.*sin(p0.x/300.+.4)+60.*sin((p0.x+p0.y)/380.));\n" +
    "  pq.y=p0.y+bw*(100.*sin(p0.x/240.+.7)+55.*cos(p0.y/260.)+50.*sin((p0.x-p0.y)/340.));\n" +
    "  float Wm=res.x/sc;vec2 uvw=vec2(.5+pq.x/Wm,.5+pq.y/720.);vec3 win=texture2D(aT,clamp(uvw,0.,1.)).rgb;\n" +
    "  vec2 qn=C+sc*rq;float nzn=clamp((vn(qn/(70.*sc))*.65+vn(qn/(34.*sc))*.35-.15)/.7,0.,1.);\n" +
    "  float inr=clamp(min(Wm*.5+30.-abs(pq.x),360.+30.-abs(pq.y))*sc2/(30.+170.*bw),0.,1.);\n" +
    "  float front=pp*1.35-(Rm/820.*.55+nzn*.45);float ma=clamp(front/.28,0.,1.);ma=ma*ma*(3.-2.*ma);\n" +
    "  float fin=seg1(s,6.7,6.95);ma=ma*(1.-fin)+fin;float m=ma*inr*(1.-fin)+fin;\n" +
    "  float lum=dot(win,vec3(.3,.55,.15));\n" +
    "  vec3 ecol=vec3(.35,.7,1.)*(.35+.9*nzn)+vec3(.7,.45,1.)*.25*(1.-nzn);\n" +
    "  float mx=clamp(1.15-pp*1.05+.4*(1.-ma),0.,1.)*(1.-fin);\n" +
    "  vec3 wc=win*(1.-mx)+ecol*(.4+1.2*lum)*mx;\n" +
    "  float ecl=exp(-pow(Rm/(120.+700.*pp),2.))*.9*(1.-seg1(s,5.8,6.8))*seg1(s,3.3,4.8);\n" +
    "  c+=ecl*(.35+.9*nzn)*ecol*.55;\n" +
    "  float du=1.5/Wm,dv=1.5/720.;\n" +
    "  vec2 gd=vec2(lumAt(uvw+vec2(du,0.))-lumAt(uvw-vec2(du,0.)),lumAt(uvw+vec2(0.,dv))-lumAt(uvw-vec2(0.,dv)))/3.;\n" +
    "  float ed=clamp(length(gd)*9.,0.,1.);float trz=clamp(ma*(1.-ma)*4.,0.,1.)*(1.-fin);\n" +
    "  float gw=exp(-pow(front/.12,2.))*clamp(inr*2.,0.,1.)*(1.-fin)*.5;\n" +
    "  c=c*(1.-m)+wc*m;\n" +
    "  c+=ed*trz*1.6*vec3(.55,.9,1.)+gw*vec3(.7,.85,1.)*.6;\n" +
    "  float q2=an*34./6.2832+log(Rm)*8.-th*5.;float ln2=clamp(1.-abs(fract(q2)-.5)*7.,0.,1.)*pow(h(vec2(mod(floor(q2),512.),7.3)),3.);\n" +
    "  c+=ln2*clamp(Rm/120.,0.,1.)*exp(-pow(Rm/900.,2.))*seg1(s,3.8,4.8)*(1.-seg1(s,5.6,6.3))*.55*(.4+.6*(1.-ma))*vec3(.7,.85,1.);\n" +
    " }\n" +
    " return c;\n" +
    "}\n" +
    "void main(){\n" +
    " vec2 P0=vec2(gl_FragCoord.x,res.y-gl_FragCoord.y);C=res*.5;\n" +
    " vec3 c;\n" +
    " if(blur>.002&&lite<.5){c=vec3(0.);for(int i=0;i<3;i++){float a=(float(i)/2.-.5)*blur;float cs=cos(a),sn=sin(a);vec2 d=P0-C;c+=scene(C+vec2(cs*d.x-sn*d.y,sn*d.x+cs*d.y));}c/=3.;}\n" +
    " else c=scene(P0);\n" +
    " c+=(h(P0)-.5)*.014*kend;\n" +
    " c*=fade;gl_FragColor=vec4(clamp(c,0.,1.),1.);}\n" +
    "";
  function sh(type, src) { var o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; }
  var prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}"));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (e) { send("failed", { reason: "shader: " + e.message }); return; }
  gl.useProgram(prog);
  var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  var loc = gl.getAttribLocation(prog, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  var U = {}; ["dT", "aT", "art", "res", "sc", "th", "phi", "u", "s", "er", "artA", "artAng", "artR", "fade", "kend", "bg", "lite", "artC", "blur", "vp"].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
  function tex(unit) { var t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([4, 5, 12, 255])); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; }
  var tD = tex(0), tA = tex(1), tArt = tex(2);
  var FS2 =
    "precision highp float;\n" +
    "uniform sampler2D dT;\n" +
    "uniform vec2 res;\n" +
    "uniform float sc,t,P;\n" +
    "float vA(float Rm,float tau){float lag=Rm/700.*2.6;float x=max(tau-lag,.0001);return .034*pow(x,2.3)/(1.+pow(Rm/500.,1.5));}\n" +
    "float vW(float Rm,float tau){float lag=Rm/700.*2.6;float x=max(tau-lag,.0001);return .034*2.3*pow(x,1.3)/(1.+pow(Rm/500.,1.5));}\n" +
    "float seg1(float t,float a,float b){float x=clamp((t-a)/(b-a),0.,1.);return x*x*x*(x*(6.*x-15.)+10.);}\n" +
    "float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}\n" +
    "void main(){\n" +
    " vec2 P0=vec2(gl_FragCoord.x,res.y-gl_FragCoord.y);vec2 C=res*.5;vec2 d0=P0-C;float R=length(d0)+.001;float Rm=R/sc;float an=atan(d0.y,d0.x);\n" +
    " float dim=seg1(t,.3,2.2)*(1.-seg1(t,P-1.8,P-.2));float vig=smoothstep(200.,1000.,Rm);\n" +
    " float ph=-vA(Rm,t);float zz=1.;vec2 q=R*zz*vec2(cos(an+ph),sin(an+ph));\n" +
    " vec3 base=texture2D(dT,clamp((C+q)/res,0.,1.)).rgb;\n" +
    " vec3 c=base*(1.-dim*(.42+.28*vig));c=mix(c,c*vec3(.82,.9,1.15),dim*.8);\n" +
    " for(int L=0;L<3;L++){float K=96.;float sw=2.6*sqrt(clamp(Rm/1200.,0.,1.5));float cc=(an-vA(Rm,t)+sw+float(L)*.9)*K/6.2832;float ci=mod(floor(cc),K)+float(L)*100.;float fc=fract(cc);\n" +
    "  float r0=200.+h(vec2(ci,1.))*1100.;float t0=.2+h(vec2(ci,2.))*3.6;float dur=2.6+h(vec2(ci,3.))*1.6;float bb=.5+h(vec2(ci,4.))*.5;float f0=.25+h(vec2(ci,5.))*.5;\n" +
    "  float pr=clamp((t-t0)/dur,0.,1.);float e=pr*pr*(1.4-.4*pr);float rp=r0*(1.-e)+12.;float act=step(.001,pr)*(1.-step(.999,pr));\n" +
    "  float dr=Rm-rp;float tr=step(0.,dr)*clamp(1.-dr/(60.+.12*r0),0.,1.);float lat=(fc-f0)*6.2832*R/K;\n" +
    "  float ln=exp(-pow(lat/(1.2*sc),2.))+.25*exp(-pow(lat/(4.*sc),2.));float fd=sin(3.14159*pr)*bb*.5;\n" +
    "  c+=mix(vec3(.55,.7,1.),vec3(1.,.8,.92),h(vec2(ci,6.)))*tr*tr*ln*fd*act*2.2;}\n" +
    " float pt=seg1(t,.9,P-.3);float br=10.+60.*(1.-pt);\n" +
    " c+=vec3(.5,.65,1.)*exp(-pow(Rm/br,2.))*1.1*pt+vec3(1.)*exp(-pow(Rm/3.5,2.))*pt;\n" +
    " c+=(h(P0)-.5)*.014;gl_FragColor=vec4(clamp(c,0.,1.),1.);}\n" +
    "";
  var P = 8, whooshOn = false, prog2, U2 = {};
  try {
    prog2 = gl.createProgram();
    gl.attachShader(prog2, sh(gl.VERTEX_SHADER, "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}"));
    gl.attachShader(prog2, sh(gl.FRAGMENT_SHADER, FS2));
    gl.linkProgram(prog2); if (!gl.getProgramParameter(prog2, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog2));
    ["dT", "res", "sc", "t", "P"].forEach(function (n) { U2[n] = gl.getUniformLocation(prog2, n); });
  } catch (e) { send("failed", { reason: "shader2: " + e.message }); return; }
  var freezeM = /[?&]freeze=([\d.]+)/.exec(location.search), freezeT = freezeM ? Number(freezeM[1]) : -1;
  if (freezeT >= 0) window.requestAnimationFrame = function () { return 0; };
  function drawPrefix(tAll) {
    gl.useProgram(prog2); gl.bindBuffer(gl.ARRAY_BUFFER, buf); var l2 = gl.getAttribLocation(prog2, "p"); gl.enableVertexAttribArray(l2); gl.vertexAttribPointer(l2, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(U2.dT, 0); gl.uniform2f(U2.res, cv.width, cv.height); gl.uniform1f(U2.sc, cv.height / 720); gl.uniform1f(U2.t, tAll); gl.uniform1f(U2.P, P);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tD);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.useProgram(prog); var l1 = gl.getAttribLocation(prog, "p"); gl.enableVertexAttribArray(l1); gl.vertexAttribPointer(l1, 2, gl.FLOAT, false, 0, 0);
  }

  gl.uniform1i(U.dT, 0); gl.uniform1i(U.aT, 1); gl.uniform1i(U.art, 2);
  var marks = [], fgaps = [], prevNow = 0, dissolveOn = false;
  function M(n) { marks.push(n + "=" + Math.round(performance.now())); }
  M("script");
  function load(unit, tx, src, cb, onErr) { var im = new Image(); im.onload = function () { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tx); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im); if (cb) cb(im); }; im.onerror = function () { if (onErr) onErr(); else send("failed", { reason: "image " + unit }); }; im.src = src; }
  load(2, tArt, "art.png");
  var shownSent = false, drawnFrames = 0, gotInit = false, SE = 7.2, deskSrc = null, lite = /[?&]lite\b/.test(location.search) ? 1 : 0, liteSet = /nolite/.test(location.search), fN = 0, fSum = 0, started = false, t0 = 0, last = 0, tApp = -1, holdLogged = false, appRect = null, hasApp = 0, finished = false, skipAt = -1, dispW = 0, dispH = 0, toneOn = false;
  var aw = document.getElementById("aw"), at = document.getElementById("at"), ab = document.getElementById("ab");
  // Angles. One table for the vortex (thV) and one for the logo and window (phiL). Both only ever grow (speed never below zero):
  // the logo is still until 2.6 s, then speeds up smoothly (zero jerk at both ends) to a peak at 4.9 s, then slows smoothly to zero at 7.2 s.
  // Each ends on a whole number of turns (4 and 3), so the window finishes upright and identical to the real window.
  var TL0 = 2.6, TP = 4.9, PV = 7.818583142920369, PL = 8.1954590963212, DT = 0.001;
  var ss = function (x) { x = cl(x); return x * x * (3 - 2 * x); };
  function omV(t) { if (t < TL0) return 2.6 * ss((t - .45) / 1.1); if (t < TP) return 2.6 + (PV - 2.6) * ss((t - TL0) / (TP - TL0)); return PV * (1 - ss((t - TP) / (SE - TP))); }
  function omL(t) { if (t < TL0) return 0; if (t < TP) return PL * ss((t - TL0) / (TP - TL0)); return PL * (1 - ss((t - TP) / (SE - TP))); }
  function mk(om) { var n = Math.round(SE / DT) + 1, a = new Float64Array(n), i; for (i = 1; i < n; i++) a[i] = a[i - 1] + (om((i - 1) * DT) + om(i * DT)) / 2 * DT; return a; }
  var tabV = mk(omV), tabL = mk(omL);
  function at2(tab, t) { var x = cl(t / SE) * (tab.length - 1), i = Math.floor(x), f = x - i; return i >= tab.length - 1 ? tab[tab.length - 1] : tab[i] * (1 - f) + tab[i + 1] * f; }
  // Generated backdrop: dark blue gradient, a soft glow and faint diagonal light bands. No screenshot, no files, no network.
  function backdrop() {
    var c = document.createElement("canvas"); c.width = 1280; c.height = 720; var g = c.getContext("2d");
    var gr = g.createLinearGradient(0, 0, 0, 720); gr.addColorStop(0, "#090d1c"); gr.addColorStop(1, "#150f29"); g.fillStyle = gr; g.fillRect(0, 0, 1280, 720);
    var rg = g.createRadialGradient(900, 250, 20, 900, 250, 430); rg.addColorStop(0, "rgba(40,55,130,.35)"); rg.addColorStop(1, "rgba(40,55,130,0)"); g.fillStyle = rg; g.fillRect(0, 0, 1280, 720);
    for (var k = 0; k < 7; k++) { var x0 = -200 + k * 230; g.fillStyle = "rgba(120,140,220," + (0.04 + 0.015 * (k % 3)) + ")"; g.beginPath(); g.moveTo(x0, 0); g.lineTo(x0 + 90, 0); g.lineTo(x0 + 420, 720); g.lineTo(x0 + 330, 720); g.closePath(); g.fill(); }
    return c;
  }
  function onMsg(m) {
    if (!m || typeof m.type !== "string") return;
    if (m.type === "init") {
      gotInit = true; if (Number(m.prefix) >= 0) P = Number(m.prefix); dispW = m.dispW; dispH = m.dispH; M("init");
      if (m.dissolve) { dissolveOn = true; document.documentElement.style.background = "transparent"; document.body.style.background = "transparent"; }
      var go; go = function () { if (freezeT >= 0) { started = true; t0 = 0; last = freezeT * 1000 - 16; var runF = function () { frame(freezeT * 1000); }; if (m.standin && m.standin.rect && freezeT - P > 0.9) compose(m.standin, false, function (c2) { if (c2) putTex(c2); runF(); }); else runF(); return; } started = true; t0 = performance.now(); last = t0; try { ab.volume = 1; ab.play(); } catch (e) { /* ignore */ } requestAnimationFrame(frame); };
      var go0 = go; go = function () { go0(); if (m.standin && m.standin.rect) setTimeout(function () { compose(m.standin, false, function (c2) { if (c2 && tApp < 0) putTex(c2); }); }, 800); };
      var useBackdrop = function () { // no usable screen picture: the same scene over a backdrop drawn here
        var fb = backdrop(); deskSrc = fb; [[0, tD], [1, tA]].forEach(function (p) { gl.activeTexture(gl.TEXTURE0 + p[0]); gl.bindTexture(gl.TEXTURE_2D, p[1]); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fb); }); go(); };
      if (m.desktop) { var bad = false; var onBad = function () { if (bad || started) return; bad = true; useBackdrop(); }; load(0, tD, m.desktop, function (im) { deskSrc = im; M("decoded"); gl.activeTexture(gl.TEXTURE0 + 1); gl.bindTexture(gl.TEXTURE_2D, tA); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im); M("uploaded"); go(); }, onBad); }
      else { useBackdrop(); }
    } else if (m.type === "app") {
      tApp = Math.max(0.001, (performance.now() - t0) / 1000 - P); // the real window is ready behind this one; nothing else to prepare
    }
  }
  // Full-screen picture for the end of the animation: the desktop picture with the app window (or, if there is none, a dark shell) placed where it is.
  function putTex(c2) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tA); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c2); }
  function compose(m, real, cb) {
    var build = function (ai) {
      var cw = Math.min(2560, Math.round(dispW * (window.devicePixelRatio || 1))), ch = Math.round(cw * dispH / dispW), fx2 = cw / dispW, fy2 = ch / dispH;
      var c2 = document.createElement("canvas"); c2.width = cw; c2.height = ch; var g2 = c2.getContext("2d");
      g2.drawImage(deskSrc, 0, 0, cw, ch);
      if (ai) g2.drawImage(ai, m.rect.x * fx2, m.rect.y * fy2, m.rect.w * fx2, m.rect.h * fy2);
      else { g2.fillStyle = "#181818"; g2.fillRect(m.rect.x * fx2, m.rect.y * fy2, m.rect.w * fx2, m.rect.h * fy2); }
      cb(c2);
    };
    if (!deskSrc) { cb(null); return; }
    if (m.app) { var ai = new Image(); ai.onload = function () { build(ai); }; ai.onerror = function () { if (real) cb(null); else build(null); }; ai.src = m.app; }
    else build(null);
  }
  bridge.on(onMsg);
  function skip() { if (skipAt < 0 && started) { skipAt = performance.now(); send("skip", {}); } }
  window.addEventListener("keydown", skip); window.addEventListener("mousedown", skip);
  function frame(now) {
    if (finished) return;
    var W = cv.clientWidth * (window.devicePixelRatio || 1), H = cv.clientHeight * (window.devicePixelRatio || 1);
    if (H > 1440) { W = W * 1440 / H; H = 1440; }
    if (cv.width !== Math.round(W) || cv.height !== Math.round(H)) { cv.width = Math.round(W); cv.height = Math.round(H); gl.viewport(0, 0, cv.width, cv.height); }
    var tAll = (now - t0) / 1000, t = tAll - P, dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (t < 0) { if (skipAt >= 0) { var fp = 1 - cl((now - skipAt) / 250); try { ab.volume = fp; } catch (e) { /* ignore */ } if (dissolveOn) cv.style.opacity = String(fp); if (fp <= 0) { finish(); return; } } drawPrefix(tAll); if (!shownSent && ++drawnFrames >= 2) { shownSent = true; send("shown", {}); } requestAnimationFrame(frame); return; }
    if (!whooshOn) { whooshOn = true; try { aw.volume = 1; aw.play(); } catch (e) { /* ignore */ } }
    if (!liteSet && t > .3) { fN++; fSum += dt; if (fN >= 24) { liteSet = true; if (fSum / fN > 0.026 || /[?&]lite\b/.test(location.search)) { lite = 1; send("lite", { avgMs: Math.round(fSum / fN * 1000) }); } } }
    var REV0 = 3.4, TWO = Math.PI * 2;
    // The approved sequence plays straight through, once, with its sound. It never waits in the middle.
    var s = t < SE ? t : SE;
    if (tApp < 0 && t > 58) { finish(); return; }
    var eV = 0, eL = 0, xV = 0, xL = 0;
    var theta = at2(tabV, s) + eV + xV, phi = at2(tabL, s) + eL + xL;
    var omNow = omV(Math.min(s, SE));
    var sc = cv.height / 720, u = seg(s, .4, 1.6), kend = 1 - seg(s, 6.0, 7.1), bgv = seg(s, 6.0, 7.1);
    var er = seg(s, 1.35, 2.5);
    var fade = 1;
    if (skipAt >= 0) fade = 1 - cl((now - skipAt) / 250);
    var cx = cv.width / 2, cy = cv.height / 2;
    var Rp = (40 + 110 * er) * sc;
    var artA = seg(s, 1.35, 1.75);
    gl.uniform2f(U.res, cv.width, cv.height); gl.uniform1f(U.sc, sc); gl.uniform1f(U.th, theta); gl.uniform1f(U.phi, phi); gl.uniform1f(U.u, u);
    gl.uniform1f(U.s, s); gl.uniform1f(U.er, er); gl.uniform1f(U.artA, artA); gl.uniform1f(U.artAng, -phi); gl.uniform1f(U.artR, Rp);
    gl.uniform1f(U.fade, fade); gl.uniform1f(U.kend, kend); gl.uniform1f(U.bg, bgv); gl.uniform1f(U.lite, lite); gl.uniform2f(U.artC, cx, cy);
    gl.uniform1f(U.blur, omNow * 0.5 / 30); gl.uniform1f(U.vp, P);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (fgaps.length < 40) { fgaps.push(Math.round(now - (prevNow || now))); if (fgaps.length === 1) M("frame1"); if (fgaps.length === 2) M("frame2"); if (fgaps.length === 40) send("marks", { list: marks.join(" "), gaps: fgaps.join(",") }); }
    prevNow = now;
    if (!shownSent && ++drawnFrames >= 2) { shownSent = true; send("shown", {}); }
    if (dissolveOn) { var al = dissolveAlpha(t); cv.style.opacity = String(al); if (tApp >= 0 && al <= 0) { finish(); return; } }
    var sp = seg(s, 2.4, 3.0) * (1 - seg(s, 3.05, 3.4)) * fade;
    tEl.style.opacity = String(sp); tEl.style.letterSpacing = (34 - 12 * seg(s, 2.4, 3.3)) * sc + "px"; tEl.style.filter = "blur(" + (1 - seg(s, 2.4, 2.9)) * 5 + "px)";
    tEl.style.top = "calc(50% + " + 215 * sc + "px)"; tEl.style.fontSize = 44 * sc + "px";
    if (aw && !aw.paused) aw.volume = fade;
    if (skipAt >= 0 && fade <= 0) { finish(); return; }
    // After the 7.2 s sequence the last frame stays on screen with no more drawing (a still frame costs the GPU nothing).
    // It closes as soon as the real app is ready (or after the time limit).
    if (t >= SE + .03) { if (dissolveOn) holdDissolve(); else holdStill(); return; }
    requestAnimationFrame(frame);
  }
  // End dissolve (v167): the live home page is already on screen under this window. Once the app reports ready, this window fades out,
  // starting at 5.0 s of the clip (alpha 1 to 0 by 7.2 s) when the app was ready by then, otherwise at the moment it is ready (0.6 s).
  // The picture frames themselves are not touched; only this window's opacity changes (needs the transparent window).
  function dissolveAlpha(t) {
    if (tApp < 0) return 1;
    var ds, L;
    if (tApp <= 5.0) { ds = 5.0; L = SE - 5.0; } else { ds = tApp; L = tApp < SE ? Math.max(0.6, SE - tApp) : 0.6; }
    return 1 - ss((t - ds) / L);
  }
  function holdDissolve() {
    if (finished) return;
    var t = (performance.now() - t0) / 1000 - P, al = dissolveAlpha(t); cv.style.opacity = String(al);
    if ((tApp >= 0 && al <= 0) || t > 58) { finish(); return; }
    requestAnimationFrame(holdDissolve);
  }
  function holdStill() {
    if (finished) return;
    if (tApp >= 0 || (performance.now() - t0) / 1000 - P > 58) { finish(); return; }
    setTimeout(holdStill, 100);
  }
  function finish() { if (finished) return; finished = true; try { aw.pause(); ab.pause(); } catch (e) { /* ignore */ } send("done", {}); }
  // "ready" is repeated until "init" arrives, so a message sent before the main process listened can never be the only one.
  (function again(n) { if (gotInit || n > 14) return; send("ready", {}); setTimeout(function () { again(n + 1); }, 600); })(0);
})();
