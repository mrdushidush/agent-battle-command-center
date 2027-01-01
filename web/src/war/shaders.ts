/**
 * The war room's shaders (WebGL2, GLSL ES 3.00).
 *
 * The room is a pre-rendered picture that stores light, not colour: two pictures
 * hold the light of several lamps in their channels, so every lamp can change
 * colour and brightness live. The hologram is real 3D, drawn with the same
 * camera that rendered the room.
 */
import { DEPTH, PLACE_COUNT } from './mountain';

export const SCREEN_VERTEX = `#version 300 es
void main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(p,0,1);}`;

// ---------- the hologram: land -> table -> picture -> the part of the screen that belongs to it
const WORLD = `
uniform mat4 P;      // the room's camera
uniform vec4 V;      // window onto the picture
uniform vec4 BX;     // the hologram's part of the screen
uniform vec4 FO;     // what is in the middle of the table (xyz), and how large (w)
uniform vec4 TB;     // size of the map, height of the glass, height of the map, where it ends at the top
uniform vec2 RO;     // turn of the map (cos, sin)
uniform float MIR,T; // 1 = the image in the glass; time
vec3 world(vec3 l){vec3 p=(l-FO.xyz)*FO.w;p.xy=mat2(RO.x,RO.y,-RO.y,RO.x)*p.xy;return vec3(p.xy*TB.x,p.z*TB.x+TB.z);}
vec3 turned(vec3 n){return vec3(mat2(RO.x,RO.y,-RO.y,RO.x)*n.xy,n.z);}
vec4 place(vec3 w){if(MIR>0.)w.z=2.*TB.y-w.z;vec4 c=P*vec4(w,1.);vec2 q=vec2(c.x,-c.y)/c.w*.5+.5;q=((q-V.xy)/V.zw-BX.xy)/BX.zw;return vec4((q.x*2.-1.)*c.w,(1.-q.y*2.)*c.w,c.z,c.w);}
`;

const HOLO_VERTEX = `#version 300 es
precision highp float;${WORLD}`;

const HOLO_FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 EYE;uniform vec4 TB,FO,WV[3],HV;uniform float T,MIR;out vec4 O;
const vec3 AMBER=vec3(1.,.40,.055),MINT=vec3(.03,.95,.52),PINK=vec3(1.,.035,.30);
// one broken number (NaN) would grow to a black square in the glow
vec4 safe(vec4 c){return dot(abs(c),vec4(1.))<1e4?max(c,0.):vec4(0.);}
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
// the hologram ends at the rim of the table and under the glass, and fades out at the top
float oval(vec3 w){return length(vec2(w.x,w.y/${DEPTH.toFixed(3)}))/TB.x;}
float cut(vec3 w){float r=oval(w);if(r>1.06||w.z<TB.y)discard;return smoothstep(TB.w,TB.w-.42,w.z);}
float rim(vec3 w){float r=oval(w);return smoothstep(.030,.0,abs(r-1.045))+smoothstep(.022,.0,w.z-TB.y)*.5*step(1.001,FO.w);}
float wave(vec2 l){float s=0.;for(int i=0;i<3;i++){float d=length(l-WV[i].xy)-WV[i].z;s+=WV[i].w*(smoothstep(.035,.0,abs(d))+.25*smoothstep(.0,-.14,d)*step(d,0.));}return s;}
float beam(vec3 w){return (.86+.14*sin(w.z*230.-T*5.))*(.94+.06*hash(vec2(floor(T*24.),floor(w.z*60.))));}
`;

export const LAND_VERTEX = `${HOLO_VERTEX}
layout(location=0)in vec3 p;layout(location=1)in vec3 n;layout(location=2)in vec4 r;layout(location=3)in vec4 b;
uniform vec4 ST[${PLACE_COUNT}];out vec3 l,w,N;out vec2 rd;out vec3 tr;out vec2 bake;out float foot,nd;
void main(){l=p;w=world(p);N=turned(n);rd=r.xy;nd=r.w;bake=b.xy;vec4 s=mix(ST[int(r.z)],ST[int(b.z)],.5*smoothstep(.022,.0,b.w-r.w));float k=smoothstep(.20,.045,r.w);tr=vec3(s.x*k,s.y*k,s.z*smoothstep(.13,.02,r.w));foot=s.w*smoothstep(.14,.03,r.w);gl_Position=place(w);}`;

export const LAND_FRAGMENT = `${HOLO_FRAGMENT}
in vec3 l,w,N;in vec2 rd;in vec3 tr;in vec2 bake;in float foot,nd;uniform float SW;uniform vec2 RO;
vec3 toLand(vec3 q){return vec3(RO.x*q.x+RO.y*q.y,-RO.y*q.x+RO.x*q.y,q.z);}
float line(float x,float f){return 1.-smoothstep(.42,1.15,abs(fract(x-.5)-.5)/max(f,1e-4));}
void main(){vec3 tq=clamp(tr,0.,2.);float k=cut(w);vec3 n=normalize(toLand(N)),v=normalize(toLand(EYE-w));float nv=abs(dot(n,v));
  float sea=1.-smoothstep(-.010,-.002,l.z),river=(1.-sea)*smoothstep(.007,.002,l.z);
  float z=l.z/.0055,fz=fwidth(z),c1=line(z,fz)*smoothstep(.9,.35,fz),z4=z/4.,c5=line(z4,fwidth(z4))*smoothstep(.85,.3,fwidth(z4));
  float gx=l.x*16.,gy=l.y*16.,grid=max(line(gx,fwidth(gx)),line(gy,fwidth(gy)));
  vec3 L=normalize(vec3(-.84,-.46,.13));float occ=clamp(bake.x,0.,1.),sun=clamp(bake.y,0.,1.),ndl=max(0.,dot(n,L)),steep=1.-smoothstep(.62,.96,n.z),spec=pow(max(0.,dot(n,normalize(L+v))),36.)*sun*occ*steep,fr=pow(max(0.,1.-nv),3.);
  vec3 col=mix(mix(AMBER,MINT,min(1.,tq.x)),PINK,min(1.,tq.y));
  float face=occ*(.006+sun*ndl*(.04+.38*steep)+.28*spec)+.06*fr*occ;
  float lines=(c1*.22+c5*.55)*(.70+.35*sun)*smoothstep(.066,.092,nd)+.30*(1.-smoothstep(0.,fwidth(nd)*1.6+.0005,abs(nd-.064)));
  float e=(face+lines)*(1.-sea)*(1.-river);
  float d=abs(rd.x),fd=fwidth(rd.x),core=1.-smoothstep(0.,max(.0048,fd*2.6),d),halo=exp(-d*d/max(1e-6,(.012+fd)*(.012+fd))),real=smoothstep(.014,.007,fd),dash=smoothstep(fd+.0016,.0,d)*step(.42,fract(rd.y*26.-T*.9))*real,on=smoothstep(.016,.009,d)*real;core*=real;halo*=real;
  float flow=.5+.5*sin(l.x*70.+l.y*40.+sin(l.y*90.)*1.5-T*1.6);
  vec3 c=col*e+vec3(.10,.50,.95)*(sea*(grid*.16+.045)+river*(.075+.05*flow));c*=1.-.42*on*(1.-sea);c+=(1.-sea)*(mix(vec3(1.,.70,.26),MINT,min(1.,tq.x))*(core*1.35+halo*.34)+vec3(1.,.86,.48)*dash*.40);
  c+=col*foot*(.16+.28*tq.z)*(1.-sea);
  float edge=smoothstep(.02,.18,length(fwidth(tq.xy))+fwidth(tq.z));c+=col*edge*.22*(1.-sea);
  float sw=fract(rd.y*.22-SW/6.2831853);c+=col*pow(sw,14.)*smoothstep(1.,.97,sw)*(.06+.22*c1);c+=vec3(1.,.85,.6)*tq.z*.10+col*wave(l.xy)*(.40+.7*c1);
  float hd=length(l.xy-HV.xy);c+=vec3(1.,.9,.6)*HV.w*(smoothstep(.005+fd,.0,abs(hd-HV.z))*1.2+.10*step(hd,HV.z));
  c+=AMBER*rim(w)*.9;O=safe(vec4(c*k*beam(w),k*mix(.88,.72,max(sea,river))));}`;

export const FORT_VERTEX = `${HOLO_VERTEX}
layout(location=0)in vec3 p;layout(location=1)in vec3 n;layout(location=2)in vec4 q;layout(location=3)in vec2 i;
uniform vec4 ST[${PLACE_COUNT}],TK;uniform float TZ;uniform float BZ[${PLACE_COUNT}];
out vec3 w,N;out vec4 st;out float up;flat out float kind;flat out vec4 s;
void main(){vec3 l=p,m=n;s=TK.w>0.?vec4(1.,0.,0.,1.):ST[int(i.x)];if(TK.w>0.){float c=cos(TK.z),d=sin(TK.z);mat2 r=mat2(c,d,-d,c);l=vec3(r*p.xy*TK.w+TK.xy,p.z*TK.w+TZ);m.xy=r*n.xy;}
  up=TK.w>0.?0.:l.z-BZ[int(i.x)];
  w=world(l);N=turned(m);st=q;kind=i.y;gl_Position=place(w);
  if(TK.w<=0.&&s.w*1.02<fract(q.z*7.13+q.w*3.7+i.x*.37)*.8)gl_Position=vec4(2.,2.,2.,1.);}`;

export const FORT_FRAGMENT = `${HOLO_FRAGMENT}
in vec3 w,N;in vec4 st;in float up;flat in float kind;flat in vec4 s;uniform vec4 TC;
void main(){float k=cut(w);vec3 n=normalize(N),v=normalize(EYE-w);float nv=abs(dot(n,v)),fr=pow(max(0.,1.-nv),2.4),lit=max(0.,dot(n,normalize(vec3(-.78,-.52,.26)))),tank=TC.w;
  float a=min(st.x,1.-st.x)*st.z,b=min(st.y,1.-st.y)*st.w,fa=fwidth(st.x)*st.z,fb=fwidth(st.y)*st.w;if(kind>2.5)a=9.;
  float ln=max(smoothstep(fa*1.7,fa*.4,a),smoothstep(fb*1.7,fb*.4,b)),tight=smoothstep(.0,3.,min(st.z/max(fa,1e-6),st.w/max(fb,1e-6)));
  float outer=smoothstep(.05,.22,min(st.z,st.w));ln*=mix(.22,1.,tight)*mix(.28,1.,outer);
  vec3 col=mix(mix(vec3(1.,.50,.11),MINT,s.x),PINK,s.y);col=mix(col,TC.rgb*.8,tank);
  float roof=smoothstep(.55,.92,n.z),taken=step(.45,s.x),lost=step(.45,s.y);
  float e=tank>.5?.055+.17*lit+.26*fr:.018+.07*lit+.16*fr+.10*roof;if(kind>1.5&&kind<2.5)e+=.7;
  if(tank<.5&&kind<.5&&n.z<.6){
    vec2 g=vec2(st.x*st.z,st.y*st.w)/.026*vec2(12.,10.),f=fwidth(g);float far=smoothstep(.75,.28,max(f.x,f.y));vec2 c=fract(g);
    float win=step(.32,c.x)*step(c.x,.68)*step(.30,c.y)*step(c.y,.70);
    float rise=taken>.5?step(up,s.x*.30):lost>.5?step(s.y*.30,up):step(.40,hash(floor(g)+s.w));
    float warm=win*rise;e+=mix(.02,warm*(taken>.5?1.25:.85),far)*step(.0015,a)*step(.0015,b);
    float gate=step(up,.045)*step(.35,st.y)*smoothstep(.55,.15,abs(st.x-.5));e+=gate*.55;
  }
  e+=s.z*(.25+.45*fr);if(lost>.5)e*=.45;
  vec3 edge=mix(col,vec3(1.,.86,.62),mix(.22,.25,tank));
  vec3 c=col*e+edge*ln*mix(1.25,1.1,tank);c+=vec3(1.,.92,.8)*s.z*(.18+.40*ln);
  if(tank<.5&&taken>.5)c=mix(c,MINT*e+vec3(.7,1.,.85)*ln, .35*step(up,s.x*.30));
  c*=k*beam(w);O=safe(vec4(c,k*(tank>.5?.88:.96)));}`;

/** The shots: letters of the code, flying in a bow */
export const SHOT_VERTEX = `${HOLO_VERTEX}
layout(location=0)in vec4 a;layout(location=1)in vec4 b;layout(location=2)in vec4 g;uniform float NOW,SZ,ASP,TAIL;out vec2 uv;out float al,flash;flat out vec4 G;out vec3 w;
// a: from, when; b: to, how long; g: letter, bow, chance, colour. Drawn twice: the letter, and with TAIL the light behind it.
vec3 path(float e){vec3 l=mix(a.xyz,b.xyz,e);l.z+=4.*e*(1.-e)*g.y;return l;}
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);float t=(NOW-a.w)/b.w;G=g;uv=c;w=vec3(0.);al=0.;flash=0.;if(t<0.||t>1.35||(TAIL>.5&&t>1.)){gl_Position=vec4(2.,2.,2.,1.);return;}
  vec3 l=path(min(t,1.));if(t>1.){float q=t-1.;vec3 o=normalize(a.xyz-b.xyz+vec3(fract(g.z*7.)-.5,fract(g.z*13.)-.5,.25)*.09);l+=o*q*.10;l.z+=q*.05-q*q*.16;}
  w=world(l);al=smoothstep(0.,.05,t)*(t>1.?smoothstep(1.35,1.,t):1.);float s=SZ*(t>1.?1.:.55+.45*smoothstep(0.,.2,t));vec4 p=place(w);
  if(TAIL>.5){w=world(path(max(t-.16,0.)));vec4 q=place(w);vec2 d=(p.xy/p.w-q.xy/q.w)*vec2(ASP,1.);d/=max(length(d),1e-5);if(c.y<.5)p=q;p.xy+=(c.x-.5)*vec2(-d.y/ASP,d.x)*s*.34;}
  else{flash=smoothstep(.14,0.,t);if(flash>0.)al=1.;p.xy+=(c-.5)*vec2(s/ASP,-s)*1.25;}
  gl_Position=p;}`;

export const SHOT_FRAGMENT = `${HOLO_FRAGMENT}
in vec2 uv;in float al,flash;flat in vec4 G;in vec3 w;uniform sampler2D GL;uniform vec3 SC[5];uniform float TAIL;
void main(){float k=cut(w);vec3 col=SC[int(G.w)];
  if(TAIL>.5){float x=(uv.x-.5)*2.;O=safe(vec4(col*uv.y*uv.y*exp(-x*x*5.)*(1.-x*x)*1.1*al*k,0.));return;}
  float i=floor(G.x);vec2 c=vec2(mod(i,16.),floor(i/16.));vec4 t=texture(GL,(c+uv)/vec2(16.,6.));float r=length(uv-.5)*2.;
  O=safe(vec4(col*((t.r*2.6+t.g*.55)*(1.-flash)+flash*(exp(-r*r*7.)-.001)*step(r,1.)*4.)*al*k,0.));}`;

/** The shield over a fortress under attack */
export const DOME_VERTICES = 30 * 12 * 6;
export const DOME_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT;out vec3 w,D;out vec2 h;
void main(){int q=gl_VertexID/6,k=gl_VertexID%6;ivec2 c=ivec2(q%30,q/30)+ivec2(k==1||k==2||k==4?1:0,k==2||k==4||k==5?1:0);float a=float(c.x)/30.*6.2831853,b=float(c.y)/12.*1.5707963;D=vec3(cos(a)*cos(b),sin(a)*cos(b),sin(b));h=vec2(a,b);w=world(AT.xyz+D*AT.w);gl_Position=place(w);}`;

export const DOME_FRAGMENT = `${HOLO_FRAGMENT}
in vec3 w,D;in vec2 h;uniform vec4 HT[8];uniform vec3 SH;
float hex(vec2 p){p.x*=1.1547;p.y+=mod(floor(p.x),2.)*.5;p=abs(fract(p)-.5);return abs(max(p.x*1.5+p.y,p.y*2.)-1.);}
void main(){float k=cut(w);vec3 d=normalize(D),v=normalize(EYE-w);float fr=pow(max(0.,1.-abs(dot(d,v))),2.4),x=hex(vec2(h.x*3.4,h.y*4.6)),ln=smoothstep(.16,.02,x),f=0.;for(int i=0;i<8;i++){float t=HT[i].w;if(t<1.){float q=acos(clamp(dot(d,HT[i].xyz),-1.,1.));f+=(1.-t)*(smoothstep(.16,.0,abs(q-t*1.1))*.8+smoothstep(.30,.0,q)*(1.-t)*1.3);}}
  vec3 col=mix(vec3(1.,.55,.16),PINK,SH.y);float e=SH.x*(.012+fr*.06+ln*.02)+f*(.35+ln*1.3)*min(1.,SH.x*3.);e+=SH.z*(ln*1.4+.4);O=safe(vec4(col*e*k*beam(w),0.));}`;

/** The beam of light over a fortress that has just fallen */
export const RAY_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT;uniform vec2 WH;uniform float ASP;out vec2 uv;out vec3 w;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);uv=c;w=world(AT.xyz);w.z+=c.y*WH.y;vec4 p=place(w);p.x+=(c.x-.5)*WH.x/ASP;gl_Position=p;}`;
export const RAY_FRAGMENT = `${HOLO_FRAGMENT}
in vec2 uv;in vec3 w;uniform vec4 RC;void main(){if(oval(w)>1.06||w.z<TB.y)discard;float x=abs(uv.x-.5)*2.,k=exp(-x*x*9.)*.5+exp(-x*x*90.);O=safe(vec4(RC.rgb*k*RC.a*pow(clamp(1.-uv.y,0.,1.),1.3)*smoothstep(0.,.02,uv.y+.02),0.));}`;

export const DUST_COUNT = 260;
export const DUST_VERTEX = `${HOLO_VERTEX}
uniform float PX;out float k;out vec3 w;void main(){float i=float(gl_VertexID);vec3 r=fract(vec3(i*.7549,i*.5698,i*.3247));float z=fract(r.z+T*(.010+.018*r.x)),q=sqrt(r.x)*1.02,a=r.y*6.2831+T*.02;w=vec3(cos(a)*q*TB.x,sin(a)*q*TB.x*${DEPTH.toFixed(3)},TB.y+z*.9);k=smoothstep(0.,.1,z)*smoothstep(1.,.5,z)*(.4+.6*sin(T*1.7+i));gl_Position=place(w);gl_PointSize=PX*(1.+2.*r.z);}`;
export const DUST_FRAGMENT = `${HOLO_FRAGMENT}
in float k;in vec3 w;void main(){vec2 d=gl_PointCoord-.5;O=safe(vec4(AMBER*max(0.,k)*smoothstep(.5,.0,length(d))*.55,0.));}`;

// ---------- the room: two pictures of light, the wall screen, the hologram and its image in the glass
export const SMOKE_FRAGMENT = `${HOLO_FRAGMENT}
in float k;in vec3 w;uniform vec3 SC;void main(){if(oval(w)>1.06||w.z<TB.y)discard;vec2 d=gl_PointCoord-.5;O=safe(vec4(SC*max(0.,k)*smoothstep(.5,.05,length(d))*.45,0.));}`;

export const SMOKE_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT;uniform float PX;out float k;out vec3 w;
void main(){float i=float(gl_VertexID);vec3 r=fract(vec3(i*.7549,i*.5698,i*.3247));float z=fract(r.z+T*(.08+.05*r.x));
  w=world(AT.xyz+vec3((r.x-.5)*AT.w, (r.y-.5)*AT.w, z*AT.w*2.4));k=AT.w>0.?smoothstep(0.,.15,z)*smoothstep(1.,.45,z)*(.35+.65*r.x):0.;
  gl_Position=place(w);gl_PointSize=PX*(1.4+2.2*z);}`;

export const SMOKE_COUNT = 36;

export const ROOM_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 R;uniform vec4 V,SC,SW,BX,RP;uniform float T;uniform mat4 IP;uniform vec3 EYE,L0,L1,L2,H0,H1,H2;
uniform sampler2D A,B,MAP,HOLO,MIRR,WALL;out vec4 O;
vec3 dec(vec3 v){return(exp2(v*10.586)-1.)/64.;}
vec3 pic(sampler2D s,vec2 q){return dec(textureLod(s,q,0.).rgb);}
void main(){vec2 u=vec2(gl_FragCoord.x/R.x,1.-gl_FragCoord.y/R.y),q=V.xy+u*V.zw;vec3 m=textureLod(MAP,q,0.).rgb,b=pic(A,q),h=pic(B,q);vec3 c=b.r*L0+b.g*L1+b.b*L2+h.r*H0+h.g*H1+h.b*H2;
  // a wave of mint light runs through the room when a fortress falls
  float rp=0.;if(RP.w>0.){float r=length((q-RP.xy)*vec2(R.x/R.y*V.z/V.w,1.));rp=exp(-pow((r-RP.z)/.055,2.))*RP.w;c+=c*rp*1.6+(b.g*vec3(.04,1.,.62)+h.g*vec3(.02,.6,.4)+b.r*vec3(.01,.12,.08))*rp*1.3;}
  // the curved wall screen
  if(m.b>.02){vec4 f=IP*vec4(q.x*2.-1.,1.-2.*q.y,.5,1.);vec3 d=normalize(f.xyz/f.w-EYE);vec2 e2=EYE.xy-vec2(0.,SC.w);float A1=dot(d.xy,d.xy),B1=dot(e2,d.xy),C1=dot(e2,e2)-SC.x*SC.x,t=(-B1+sqrt(max(0.,B1*B1-A1*C1)))/A1;vec3 w=EYE+d*t;float a=atan(w.x,w.y-SC.w);vec2 s=vec2((a-SW.x)/(SW.y-SW.x),(SW.z-w.z)/(SW.z-SC.y));
    vec2 g=vec2(a*SC.x,w.z)*2.4,fg=fwidth(g);float ln=max(1.-smoothstep(.6,1.6,abs(fract(g.x-.5)-.5)/max(fg.x,1e-4)),1.-smoothstep(.6,1.6,abs(fract(g.y-.5)-.5)/max(fg.y,1e-4)));vec3 e=vec3(.006,.020,.034)+vec3(.004,.020,.030)*ln;
    if(s.x>0.&&s.x<1.&&s.y>0.&&s.y<1.){vec3 x=texture(WALL,vec2(s.x,s.y*SW.w)).rgb;x*=x;e=e*(1.-.6*max(x.r,max(x.g,x.b)))+x*1.35;}e*=(.90+.10*sin(w.z*420.))*(.93+.07*sin(w.z*3.+T*.9));c+=e*m.b*(1.+rp*1.5);}
  vec2 k=(u-BX.xy)/BX.zw;if(k.x>0.&&k.x<1.&&k.y>0.&&k.y<1.){if(m.g>.02)c+=textureLod(MIRR,vec2(k.x,1.-k.y),1.2).rgb*.17*m.g;vec4 x=textureLod(HOLO,vec2(k.x,1.-k.y),0.);c=c*(1.-x.a*m.r)+x.rgb*m.r;}
  O=vec4(c,0.);}`;

// ---------- glow and film curve
const FINITE = `bool ok(vec4 c){return !any(equal(floatBitsToUint(c)&uvec4(0x7f800000u),uvec4(0x7f800000u)));}`;

export const DOWN_FRAGMENT = `#version 300 es
precision highp float;uniform sampler2D A;uniform vec2 R;uniform float K;out vec4 O;
${FINITE}
vec4 tap(vec2 u){vec4 c=texture(A,u);return ok(c)?c:vec4(0.);}
void main(){vec2 u=gl_FragCoord.xy/R,d=.5/R;vec4 c=tap(u)*4.;c+=tap(u+d*vec2(-1,-1))+tap(u+d*vec2(1,-1))+tap(u+d*vec2(-1,1))+tap(u+d*vec2(1,1));c*=.125;if(K>0.)c.rgb/=1.+max(c.r,max(c.g,c.b))*.03;O=c;}`;

export const UP_FRAGMENT = `#version 300 es
precision highp float;uniform sampler2D A;uniform vec2 R,D;out vec4 O;
void main(){vec2 u=gl_FragCoord.xy/R,d=1./D;vec3 c=texture(A,u).rgb*4.;c+=2.*(texture(A,u+vec2(d.x,0)).rgb+texture(A,u-vec2(d.x,0)).rgb+texture(A,u+vec2(0,d.y)).rgb+texture(A,u-vec2(0,d.y)).rgb);
c+=texture(A,u+d).rgb+texture(A,u-d).rgb+texture(A,u+vec2(d.x,-d.y)).rgb+texture(A,u+vec2(-d.x,d.y)).rgb;O=vec4(c/16.*.92,1);}`;

export const POST_FRAGMENT = `#version 300 es
precision highp float;uniform sampler2D A,B1;uniform vec2 R;uniform float T;uniform vec3 G;out vec4 O;
// G: glow, exposure, darken the left side behind the mission panel
${FINITE}
float h(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
// AgX film curve
vec3 agx(vec3 v){v=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104)*max(v,0.);v=(clamp(log2(max(v,1e-10)),-12.47393,4.026069)+12.47393)/16.5;vec3 a=v*v,b=a*a;
  v=15.5*b*a-40.14*b*v+31.96*b-6.868*a*v+.4298*a+.1191*v-.00232;v=pow(max(v,0.),vec3(1.36));float l=dot(v,vec3(.2126,.7152,.0722));v=l+1.32*(v-l);
  return clamp(mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116)*v,0.,1.);}
void main(){vec2 u=gl_FragCoord.xy/R;vec4 s=textureLod(A,u,0.);vec3 b=textureLod(B1,u,0.).rgb;if(!ok(s))s=vec4(b*.16,0.);
  vec3 c=s.rgb*(1.-G.x*.35)+b*G.x*.3125;c*=1.-.28*clamp((u.x-.5)*(u.x-.5)*2.4+(u.y*2.-1.)*(u.y*2.-1.)*.35,0.,1.);c*=1.-G.z*smoothstep(.40,.0,u.x);
  c=agx(c*G.y);float n=h(gl_FragCoord.xy+fract(T)*61.)-.5;O=vec4(c+n*(.012+.012*(1.-c)),1);}`;
