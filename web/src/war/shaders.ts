/**
 * The war room's shaders (WebGL2, GLSL ES 3.00).
 *
 * The room is a pre-rendered picture that stores light, not colour: two pictures
 * hold the light of several lamps in their channels, so every lamp can change
 * colour and brightness live. The hologram is real 3D, drawn with the same
 * camera that rendered the room.
 */
import { CORE, DEPTH } from './land';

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
// to the right, as the camera sees it: what always turns to the camera is measured along this
vec3 aside(float r){return vec3(RO.x*r,-RO.y*r,0.);}
vec4 place(vec3 w){if(MIR>0.)w.z=2.*TB.y-w.z;vec4 c=P*vec4(w,1.);vec2 q=vec2(c.x,-c.y)/c.w*.5+.5;q=((q-V.xy)/V.zw-BX.xy)/BX.zw;return vec4((q.x*2.-1.)*c.w,(1.-q.y*2.)*c.w,c.z,c.w);}
`;

export const HOLO_VERTEX = `#version 300 es
precision highp float;${WORLD}`;

export const HOLO_FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 EYE;uniform vec4 TB,FO,WV[3],HV;uniform float T,MIR,OUT,BORN;out vec4 O;
// OUT: 0 is the table in the room, 1 the open field. BORN: how far a new land has come up
const vec3 AMBER=vec3(1.,.40,.055),MINT=vec3(.03,.95,.52),PINK=vec3(1.,.035,.30);
// one broken number (NaN) would grow to a black square in the glow
vec4 safe(vec4 c){return dot(abs(c),vec4(1.))<1e4?max(c,0.):vec4(0.);}
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
// the hologram ends at the rim of the table and under the glass, and fades out at the top
uniform highp sampler2D DEP;uniform vec4 DZ; // DZ: the two numbers that make a distance out of a depth, 1 / size of the picture (0 = the mirror, which has a real depth test)
float far(float d){return DZ.y/((d*2.-1.)-DZ.x);}
float behind(float soft){if(DZ.z<=0.)return 1.;return clamp((far(texelFetch(DEP,ivec2(gl_FragCoord.xy),0).r)-far(gl_FragCoord.z))/soft,0.,1.);}
float oval(vec3 w){return length(vec2(w.x,w.y/${DEPTH.toFixed(3)}))/TB.x*(1.-OUT);}
// call it first and on its own: inside a longer formula Direct3D can't build the shader, and the whole picture is lost
float cut(vec3 w){float r=oval(w),b=length(w.xy)/TB.x,f=OUT*90.;if(r>1.06||b>BORN||w.z<TB.y-f)discard;return smoothstep(TB.w+f,TB.w-.2+f,w.z);}
float born(vec3 w){return smoothstep(.10,0.,BORN-length(w.xy)/TB.x);}
float rim(vec3 w){float r=oval(w);return smoothstep(.015,.0,abs(r-1.048))*1.25+smoothstep(.014,.0,w.z-TB.y)*.5*step(.95,FO.w)*(1.-OUT);}
float wave(vec2 l){float s=0.;for(int i=0;i<3;i++){float d=length(l-WV[i].xy)-WV[i].z;s+=WV[i].w*(smoothstep(.035,.0,abs(d))+.25*smoothstep(.0,-.14,d)*step(d,0.));}return s;}
`;

// ---------- the sun: one for everything that stands on the land, and who stands in its way
// KL: towards the light. KR, KU: the two sides of the picture that it sees. LB: the part of the land in that picture, middle and half of its size
export const LIGHT = `uniform vec3 KL,KR,KU;uniform vec4 LB;
vec3 fromLight(vec3 l){return vec3((dot(l,KR)-LB.x)/LB.z,(dot(l,KU)-LB.y)/LB.w,-dot(l,KL)/2.4);}`;
/** Pictures of the ground cover the square in the middle of the land */
const SQUARE = (2 * CORE).toFixed(4);
/** Whose ground it is: taken, lost, hit, belongs to a task. See territory.ts */
export const GROUND = `uniform sampler2D MAP;vec4 ground(vec2 l){return texture(MAP,l/${SQUARE}+.5);}`;

/** The sky of each land, for the open field and for whatever mirrors it. HZ: the air at the horizon, TP: straight above */
export const SKY = `uniform vec3 HZ,TP,SUN;
float sn(vec2 p){vec2 i=floor(p),f=p-i;f=f*f*(3.-2.*f);vec4 a=fract(sin(vec4(dot(i,vec2(127.1,311.7)),dot(i+vec2(1.,0.),vec2(127.1,311.7)),dot(i+vec2(0.,1.),vec2(127.1,311.7)),dot(i+1.,vec2(127.1,311.7))))*43758.5453);return mix(mix(a.x,a.y,f.x),mix(a.z,a.w,f.x),f.y);}
vec3 sky(vec3 d,vec3 kl,float cover,float t){float h=max(d.z,0.);vec3 c=mix(HZ,TP,1.-exp(-h*4.6));float s=max(dot(d,kl),0.);c+=SUN*(.030*pow(s,7.)+.10*pow(s,90.)+1.4*smoothstep(.99955,.99975,s));
  vec2 p=d.xy/(h+.11)*1.3+t*vec2(.006,.003);vec2 o=vec2(sn(p*1.3+5.),sn(p*1.3+9.))*.9;float n=sn(p+o)*.46+sn(p*2.3+o+3.)*.26+sn(p*4.9+8.)*.16+sn(p*10.3)*.12,q=smoothstep(.70-cover*.62,.90-cover*.50,n)*smoothstep(.01,.16,h);
  return mix(c,mix(HZ*.72,HZ*.50+SUN*.165,smoothstep(.95-cover*.5,.52-cover*.3,n)),q*.88);}
`;

/** What stands in the light: only how far away it is */
export const SHADOW_FRAGMENT = `#version 300 es
precision highp float;void main(){}`;
/** What the machines leave in the ground: two ruts from where they were to where they are, in a picture of the land */
export const RUT_VERTEX = `#version 300 es
precision highp float;uniform vec4 FT;uniform float HALF;out float x;
void main(){vec2 d=normalize(FT.zw-FT.xy);x=float(gl_VertexID&1)*2.-1.;vec2 q=((gl_VertexID>>1)==0?FT.xy-d*HALF*.1:FT.zw+d*HALF*.1)+vec2(-d.y,d.x)*x*HALF;gl_Position=vec4(q/${CORE.toFixed(3)},0.,1.);}`;
export const RUT_FRAGMENT = `#version 300 es
precision highp float;in float x;uniform vec2 K;out vec4 O;void main(){O=vec4(K.x>0.?K.x:smoothstep(.19,.10,abs(abs(x)-.60))*.8,K.y,0.,1.);}`;

/** A burnt place: black in the middle, with rays to all sides */
export const SCORCH_VERTEX = `#version 300 es
precision highp float;uniform vec4 AT;out vec2 q;void main(){q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;gl_Position=vec4((AT.xy+q*AT.z)/${CORE.toFixed(3)},0.,1.);}`;
export const SCORCH_FRAGMENT = `#version 300 es
precision highp float;in vec2 q;uniform vec4 AT;out vec4 O;float h(float x){return fract(sin(x*127.1)*43758.5);}
void main(){float r=length(q),a=atan(q.y,q.x)*2.865+AT.x*900.,i=floor(a),f=fract(a),ray=mix(h(mod(i,18.)),h(mod(i+1.,18.)),f*f*(3.-2.*f));O=vec4(0.,AT.w*(smoothstep(.62,.12,r)+.55*smoothstep(.35+.65*ray,.1,r))*.8,0.,1.);}`;

/** The shield over a fortress under attack */
export const DOME_VERTICES = 30 * 12 * 6;
export const DOME_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT;out vec3 w,D;out vec2 h;
void main(){int q=gl_VertexID/6,k=gl_VertexID%6;ivec2 c=ivec2(q%30,q/30)+ivec2(k==1||k==2||k==4?1:0,k==2||k==4||k==5?1:0);float a=float(c.x)/30.*6.2831853,b=float(c.y)/12.*1.5707963;D=vec3(cos(a)*cos(b),sin(a)*cos(b),sin(b));h=vec2(a,b);w=world(AT.xyz+D*AT.w);gl_Position=place(w);}`;

export const DOME_FRAGMENT = `${HOLO_FRAGMENT}
in vec3 w,D;in vec2 h;uniform vec4 HT[8];uniform vec3 SH;
float hex(vec2 p){p.x*=1.1547;p.y+=mod(floor(p.x),2.)*.5;p=abs(fract(p)-.5);return abs(max(p.x*1.5+p.y,p.y*2.)-1.);}
void main(){float k=cut(w)*behind(.03);vec3 d=normalize(D),v=normalize(EYE-w);float fr=pow(max(0.,1.-abs(dot(d,v))),2.4),x=hex(vec2(h.x*3.4,h.y*4.6)),ln=smoothstep(.16,.02,x),f=0.;for(int i=0;i<8;i++){float t=HT[i].w;if(t<1.){float q=acos(clamp(dot(d,HT[i].xyz),-1.,1.));f+=(1.-t)*(smoothstep(.18,.0,abs(q-t*1.1))*.85+smoothstep(.32,.0,q)*(1.-t)*.9);}}
  vec3 col=mix(vec3(1.,.55,.16),PINK,SH.y);float e=SH.x*(.012+fr*.06+ln*.02)+f*(.22+ln*1.3)*min(1.,SH.x*3.);e+=SH.z*(ln*1.4+.4);O=safe(vec4(col*e*k+vec3(1.,.86,.55)*f*.07*k,0.));}`;

/** The beam of light over a fortress that has just fallen */
export const RAY_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT;uniform vec2 WH;uniform float ASP;out vec2 uv;out vec3 w;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);uv=c;w=world(AT.xyz);w.z+=c.y*WH.y;vec4 p=place(w);p.x+=(c.x-.5)*WH.x/ASP;gl_Position=p;}`;
export const RAY_FRAGMENT = `${HOLO_FRAGMENT}
in vec2 uv;in vec3 w;uniform vec4 RC;void main(){if(oval(w)>1.06||w.z<TB.y-OUT*90.)discard;float x=abs(uv.x-.5)*2.,k=(exp(-x*x*9.)*.5+exp(-x*x*90.))*behind(.05);O=safe(vec4(RC.rgb*k*RC.a*pow(clamp(1.-uv.y,0.,1.),1.3)*smoothstep(0.,.02,uv.y+.02),0.));}`;

/** What floats over the table, and outside what the sky sends down: dust, snow, ash */
export const DUST_COUNT = 260;
export const DUST_VERTEX = `${HOLO_VERTEX}
uniform float PX,OUT;uniform vec2 AR;out float k;out vec3 w; // AR: how fast it sinks, how large it is
void main(){float i=float(gl_VertexID);vec3 r=fract(vec3(i*.7549,i*.5698,i*.3247));
  if(OUT<.5){float z=fract(r.z+T*(.010+.018*r.x)),q=sqrt(r.x)*1.02,a=r.y*6.2831+T*.02;w=vec3(cos(a)*q*TB.x,sin(a)*q*TB.x*${DEPTH.toFixed(3)},TB.y+z*.9);k=smoothstep(0.,.1,z)*smoothstep(1.,.5,z)*(.4+.6*sin(T*1.7+i))*.55;}
  else{float z=fract(r.z-T*AR.x*(.7+.6*r.x));vec2 q=(fract(r.xy+vec2(T*(.012+.01*r.z)+.02*sin(T*.5+i),T*.005))*2.-1.)*TB.x*1.15;w=vec3(q.x,q.y-TB.x*.5,TB.y+(z-.12)*2.6);k=smoothstep(0.,.1,z)*smoothstep(1.,.85,z)*.6;}
  vec4 c=place(w);gl_Position=c;gl_PointSize=OUT<.5?PX*(1.+2.*r.z):clamp(PX*AR.y*(1.+1.6*r.z)*7./max(c.w,.4),1.,PX*7.);}`;
export const DUST_FRAGMENT = `${HOLO_FRAGMENT}
in float k;in vec3 w;uniform vec3 DC;void main(){vec2 d=gl_PointCoord-.5;float e=max(0.,k)*smoothstep(.5,.0,length(d))*(OUT<.5?1.:behind(.02));O=safe(OUT<.5?vec4(AMBER*e,0.):vec4(DC*e*1.15,e*.75));}`;

/** Behind a machine that drives: dust that rises and spreads (HOT 0), and what its engine blows out (HOT 1) */
export const TRAIL_COUNT = 14;
export const TRAIL_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT,TU;uniform float PX,HOT,ASP;out float k;out vec3 w;
void main(){float i=float(gl_VertexID);vec3 r=fract(vec3(i*.7549,i*.5698,i*.3247)+AT.w*71.);float z=fract(r.z+T*mix(.9,2.6,HOT)*(.7+.6*r.x)),s=sin(T*.7+i*2.4);
  vec2 o=vec2(-.9-z*mix(3.2,.9,HOT),(r.y-.5)*mix(1.3+z*1.3,.34,HOT)+s*.08);vec3 l=AT.xyz+vec3(TU.x*o.x-TU.y*o.y,TU.y*o.x+TU.x*o.y,mix(.12+z*.75,.42+z*.25,HOT))*AT.w;
  w=world(l);k=smoothstep(0.,.10,z)*pow(1.-z,1.4)*(.5+.5*r.x);vec4 c=place(w),e=place(world(l+aside(AT.w)));gl_Position=c;gl_PointSize=max(2.,PX*ASP*abs(e.x/e.w-c.x/c.w)*mix(.55+1.7*z,.22+.35*z,HOT));}`;
export const TRAIL_FRAGMENT = `${HOLO_FRAGMENT}
in float k;in vec3 w;uniform vec3 SC;void main(){float q=cut(w)*behind(.03);vec2 d=gl_PointCoord-.5;float e=max(0.,1.-4.*dot(d,d));O=safe(vec4(SC*k*e*e*q,0.));}`;

// ---------- the room: two pictures of light, the wall screen, the hologram and its image in the glass
export const ROOM_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 R;uniform vec4 V,SC,SW,BX,RP;uniform float T;uniform mat4 IP;uniform vec3 EYE,L0,L1,L2,H0,H1,H2;
uniform sampler2D A,B,MAP,HOLO,MIRR,WALL;out vec4 O;uniform mat4 IF;uniform vec3 EF,KL;uniform vec2 RO,OC; // the same for the camera outside; OC: how far it is outside, clouds
${SKY}vec3 dec(vec3 v){return(exp2(v*10.586)-1.)/64.;}
vec3 pic(sampler2D s,vec2 q){return dec(textureLod(s,q,0.).rgb);}
void main(){vec2 u=vec2(gl_FragCoord.x/R.x,1.-gl_FragCoord.y/R.y),q=V.xy+u*V.zw;vec3 m=textureLod(MAP,q,0.).rgb,b=pic(A,q),h=pic(B,q);vec3 c=b.r*L0+b.g*L1+b.b*L2+h.r*H0+h.g*H1+h.b*H2;
  // a wave of mint light runs through the room when a fortress falls
  float rp=0.;if(RP.w>0.){float r=length((q-RP.xy)*vec2(R.x/R.y*V.z/V.w,1.));rp=exp(-pow((r-RP.z)/.055,2.))*RP.w;c+=c*rp*1.6+(b.g*vec3(.04,1.,.62)+h.g*vec3(.02,.6,.4)+b.r*vec3(.01,.12,.08))*rp*1.3;}
  // the curved wall screen
  if(m.b>.02){vec4 f=IP*vec4(q.x*2.-1.,1.-2.*q.y,.5,1.);vec3 d=normalize(f.xyz/f.w-EYE);vec2 e2=EYE.xy-vec2(0.,SC.w);float A1=dot(d.xy,d.xy),B1=dot(e2,d.xy),C1=dot(e2,e2)-SC.x*SC.x,t=(-B1+sqrt(max(0.,B1*B1-A1*C1)))/A1;vec3 w=EYE+d*t;float a=atan(w.x,w.y-SC.w);vec2 s=vec2((a-SW.x)/(SW.y-SW.x),(SW.z-w.z)/(SW.z-SC.y));
    vec2 g=vec2(a*SC.x,w.z)*2.4,fg=fwidth(g);float ln=max(1.-smoothstep(.6,1.6,abs(fract(g.x-.5)-.5)/max(fg.x,1e-4)),1.-smoothstep(.6,1.6,abs(fract(g.y-.5)-.5)/max(fg.y,1e-4)));vec3 e=vec3(.006,.020,.034)+vec3(.004,.020,.030)*ln;
    if(s.x>0.&&s.x<1.&&s.y>0.&&s.y<1.){vec3 x=texture(WALL,vec2(s.x,s.y*SW.w)).rgb;x*=x;e=e*(1.-.6*max(x.r,max(x.g,x.b)))+x*1.35;}e*=(.90+.10*sin(w.z*420.))*(.93+.07*sin(w.z*3.+T*.9));c+=e*m.b*(1.+rp*1.5);}
  if(OC.x>0.){vec4 f=IF*vec4(q.x*2.-1.,1.-2.*q.y,.5,1.);vec3 d=normalize(f.xyz/f.w-EF);d=vec3(RO.x*d.x+RO.y*d.y,-RO.y*d.x+RO.x*d.y,d.z);c=mix(c,sky(d,KL,OC.y,T),OC.x);}
  vec2 k=(u-BX.xy)/BX.zw;if(k.x>0.&&k.x<1.&&k.y>0.&&k.y<1.){if(m.g>.02&&OC.x<1.)c+=textureLod(MIRR,vec2(k.x,1.-k.y),1.2).rgb*.17*m.g*(1.-OC.x);vec4 x=textureLod(HOLO,vec2(k.x,1.-k.y),0.);float see=mix(m.r,1.,OC.x);c=c*(1.-x.a*see)+x.rgb*see;}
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

// ---------- fire and smoke: films of a simulation, one picture per moment, always turned to the camera
const FILMS = `uniform highp sampler2DArray FILM;vec4 still(vec2 u,float n,float film){vec2 c=vec2(mod(n,8.),floor(n/8.)),q=(c+clamp(u,.004,.996))/8.;vec3 a=texture(FILM,vec3(q,film*2.)).rgb;return vec4(a*a*vec3(.18,.50,.42),texture(FILM,vec3(q,film*2.+1.)).r);}`;
export const FILM_VERTEX = `${HOLO_VERTEX}
layout(location=0)in vec4 a;layout(location=1)in vec4 b;layout(location=2)in vec4 c;uniform float ASP;out vec2 uv;out vec3 w;flat out vec4 B,C;
// a: place, size; b: age, film, chance, heat; c: colour of the smoke, how thick
void main(){vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1);B=b;C=c;uv=vec2(b.z<.5?q.x:1.-q.x,q.y);float wide=a.w*(b.y<.5?4.1:3.4);vec4 m=place(world(a.xyz)),r=place(world(a.xyz+aside(wide*.5)));float s=abs(r.x/r.w-m.x/m.w);
  // the film's camera looks down on the blast: its ground is a little above the lower edge. In the glass everything is upside down
  w=world(a.xyz+aside((q.x-.5)*wide)+vec3(0.,0.,(.80-q.y)*wide*.9));vec2 o=vec2((q.x-.5)*2.*s,(.80-q.y)*2.*s*ASP*(MIR>0.?-1.:1.));gl_Position=vec4(m.xy+o*m.w,m.zw);}`;
export const FILM_FRAGMENT = `${HOLO_FRAGMENT}
${FILMS}in vec2 uv;in vec3 w;flat in vec4 B,C;
void main(){if(oval(w)>1.10)discard;float n=B.x*63.,i=floor(n);vec4 t=mix(still(uv,i,B.y),still(uv,min(i+1.,63.),B.y),n-i);vec2 rim=min(uv,1.-uv);t*=smoothstep(0.,.07,min(rim.x,rim.y));if(t.a<.003)discard;
  // the fire: white hot, orange, dark red. How hot it is comes from the simulation
  float e=t.r*sqrt(t.r)*B.w*(B.y<.5?16.:15.);vec3 fire=vec3(e*2.0,e*.36+e*e*.26,e*.008+e*e*e*.014)*(B.y<.5?mix(3.4,1.5,smoothstep(0.,.22,B.x)):1.7);
  float k=C.w*behind(.045)*smoothstep(TB.w+OUT*90.,TB.w-.3+OUT*90.,w.z);vec3 smoke=C.rgb*(t.g*vec3(1.,.85,.66)*4.4+t.b*vec3(.62,.74,.92)*1.1+t.a*vec3(1.,.50,.10)*B.w*smoothstep(.22,.0,B.x)*.22);
  O=safe(vec4((smoke+fire)*k,t.a*k));}`;

/** Sparks and splinters of a blast: they fly out, fall, and draw a streak */
export const SPARKS = 46;
export const SPARK_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT;uniform vec3 AG;uniform float ASP;out vec2 uv;out vec3 w;out float hot;
// AG: age in seconds, how long it lasts, chance
vec3 fly(vec3 d,float t){return AT.xyz+(d*(1.-exp(-t*3.2))*1.05+vec3(0.,0.,-1.15*t*t))*AT.w*2.6;}
void main(){float i=float(gl_InstanceID);vec3 r=fract(vec3(i*.7549,i*.5698,i*.3247)+AG.z*vec3(7.,13.,29.));vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1);uv=q;float a=r.x*6.2831853,life=AG.y*(.45+.55*r.z),t=AG.x;vec3 d=vec3(cos(a)*(.35+r.y),sin(a)*(.35+r.y),.75+1.5*r.z)*(.55+.75*fract(r.y*9.));hot=1.-t/life;
  if(hot<0.){gl_Position=vec4(2.,2.,2.,1.);w=vec3(0.);return;}vec3 l=fly(d,t),o=fly(d,max(0.,t-.034));if(l.z<AT.z-AT.w*.3){gl_Position=vec4(2.,2.,2.,1.);w=vec3(0.);return;}
  w=world(l);vec4 p=place(w),e=place(world(o)),u=place(world(l+aside(AT.w)));vec2 g=(p.xy/p.w-e.xy/e.w)*vec2(ASP,1.);g/=max(length(g),1e-5);float s=abs(u.x/u.w-p.x/p.w)*ASP*mix(.006,.019,r.z*r.z);if(q.y<.5)p=e;p.xy+=(q.x-.5)*2.*vec2(-g.y/ASP,g.x)*max(s,.0008)*p.w;gl_Position=p;}`;
export const SPARK_FRAGMENT = `${HOLO_FRAGMENT}
in vec2 uv;in vec3 w;in float hot;void main(){float q=cut(w)*behind(.01),x=(uv.x-.5)*2.;O=safe(vec4(mix(vec3(1.,.16,.02),vec3(1.,.50,.14),hot)*hot*(1.-x*x)*uv.y*uv.y*7.*q,0.));}`;

// ---------- between the solid things and the light: where corners are dark
/** How open every point lies, from the depth alone. Half the size of the picture */
export const OPEN_FRAGMENT = `#version 300 es
precision highp float;uniform highp sampler2D DEP;uniform mat4 INV;uniform vec2 R;uniform vec3 EYE;uniform float REACH;out vec4 O;
// INV: from this picture back to the room
vec3 spot(vec2 u){vec4 w=INV*vec4(u*2.-1.,textureLod(DEP,u,0.).r*2.-1.,1.);return w.xyz/w.w;}
void main(){vec2 u=gl_FragCoord.xy/R,e=1./R;if(textureLod(DEP,u,0.).r>=1.){O=vec4(1.);return;}vec3 p=spot(u),a=spot(u+vec2(e.x,0.))-p,b=p-spot(u-vec2(e.x,0.)),c=spot(u+vec2(0.,e.y))-p,d=p-spot(u-vec2(0.,e.y));
  vec3 n=normalize(cross(dot(a,a)<dot(b,b)?a:b,dot(c,c)<dot(d,d)?c:d));if(dot(n,EYE-p)<0.)n=-n;float far=length(EYE-p),turn=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))*6.2831853,s=0.,t=0.;
  // two rings: cracks between the parts, and the foot of whatever stands on the ground
  for(int i=0;i<18;i++){float k=(float(i)+.5)/18.,wide=REACH*mix(.16,1.,k*k),g=turn+float(i)*2.39996;vec2 o=vec2(cos(g),sin(g)*.8)*sqrt(k)*wide/far*vec2(R.y/R.x,1.)*1.15;vec3 v=spot(u+o)-p;float q=dot(v,v),h=max(0.,dot(v,n)-.06*wide-.0006*far)/(sqrt(q)+1e-5),f=max(0.,1.-q/(wide*wide*2.2));s+=h*f*(1.6-.6*k);t+=1.;}
  O=vec4(clamp(1.-s/t*2.5,0.,1.));}`;
/** Puts it on the picture, smoothed over the neighbours that are as far away */
export const SHADE_FRAGMENT = `#version 300 es
precision highp float;uniform sampler2D A,B1;uniform highp sampler2D DEP;uniform vec4 DZ;uniform vec2 R;uniform float K;out vec4 O;
float far(float d){return DZ.y/((d*2.-1.)-DZ.x);}
void main(){vec2 u=gl_FragCoord.xy/R;vec4 c=textureLod(A,u,0.);if(K<=0.){O=c;return;}float z=far(textureLod(DEP,u,0.).r),s=0.,t=0.;for(int y=-2;y<2;y++)for(int x=-2;x<2;x++){vec2 o=(vec2(x,y)+.5)*2./R;float w=exp(-abs(far(textureLod(DEP,u+o,0.).r)-z)*60.)+1e-3;s+=textureLod(B1,u+o,0.).r*w;t+=w;}
  float a=mix(1.,s/t,K*(1.-smoothstep(.55,1.8,max(c.r,max(c.g,c.b)))));O=vec4(c.rgb*mix(vec3(a),vec3(a,sqrt(a)*a+.0,a)*vec3(1.06,1.,.94),.3),c.a);}`;

/** Over every target that somebody still has to take: a small sign that always turns to the camera */
export const MARK_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT;uniform float ASP;out vec2 q;out vec3 w;void main(){q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;w=world(AT.xyz);vec4 p=place(w);p.xy+=q*AT.w*vec2(1./ASP,1.)*p.w;gl_Position=p;}`;
export const MARK_FRAGMENT = `${HOLO_FRAGMENT}
in vec2 q;in vec3 w;uniform vec4 MC;void main(){if(oval(w)>1.06||length(w.xy)/TB.x>BORN)discard;
  // a diamond that points down to its target; MC.a: how much it beats
  float d=abs(q.x)*1.25+abs(q.y+.05),e=fwidth(d),ring=smoothstep(.10+e,.10,abs(d-.70)),in1=smoothstep(.36+e,.36,d),beat=MC.a*smoothstep(.20,.0,abs(d-(.75+.5*fract(T*.9))))*(1.-fract(T*.9));
  float k=max(max(ring,in1),beat);O=safe(vec4(MC.rgb*k*1.5,k*.85));}`;
