/**
 * The war room's shaders (WebGL2, GLSL ES 3.00).
 *
 * The room is a pre-rendered picture that stores light, not colour: two pictures
 * hold the light of several lamps in their channels, so every lamp can change
 * colour and brightness live. The hologram is real 3D, drawn with the same
 * camera that rendered the room.
 */
import { DEPTH, LAND_EDGE } from './land';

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

export const HOLO_VERTEX = `#version 300 es
precision highp float;${WORLD}`;

export const HOLO_FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 EYE;uniform vec4 TB,FO,WV[3],HV;uniform float T,MIR;out vec4 O;
const vec3 AMBER=vec3(1.,.40,.055),MINT=vec3(.03,.95,.52),PINK=vec3(1.,.035,.30);
// one broken number (NaN) would grow to a black square in the glow
vec4 safe(vec4 c){return dot(abs(c),vec4(1.))<1e4?max(c,0.):vec4(0.);}
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
// the hologram ends at the rim of the table and under the glass, and fades out at the top
uniform highp sampler2D DEP;uniform vec4 DZ; // DZ: the two numbers that make a distance out of a depth, 1 / size of the picture (0 = the mirror, which has a real depth test)
float far(float d){return DZ.y/((d*2.-1.)-DZ.x);}
float behind(float soft){if(DZ.z<=0.)return 1.;return clamp((far(texelFetch(DEP,ivec2(gl_FragCoord.xy),0).r)-far(gl_FragCoord.z))/soft,0.,1.);}
float oval(vec3 w){return length(vec2(w.x,w.y/${DEPTH.toFixed(3)}))/TB.x;}
// call it first and on its own: inside a longer formula Direct3D can't build the shader, and the whole picture is lost
float cut(vec3 w){float r=oval(w);if(r>1.06||w.z<TB.y)discard;return smoothstep(TB.w,TB.w-.2,w.z);}
float rim(vec3 w){float r=oval(w);return smoothstep(.015,.0,abs(r-1.048))*1.25+smoothstep(.014,.0,w.z-TB.y)*.5*step(1.001,FO.w);}
float wave(vec2 l){float s=0.;for(int i=0;i<3;i++){float d=length(l-WV[i].xy)-WV[i].z;s+=WV[i].w*(smoothstep(.035,.0,abs(d))+.25*smoothstep(.0,-.14,d)*step(d,0.));}return s;}
`;

// ---------- the key light: one for everything that stands on the land, and who stands in its way
const glsl = (v: readonly number[]) => `vec3(${v.map((x) => x.toFixed(6)).join()})`;
const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));
/** Towards the light, and the two sides of the picture that it sees */
export const KEY = unit([-0.7, -0.44, 0.56]);
export const KEY_RIGHT = unit([-KEY[1], KEY[0], 0]);
export const KEY_UP = [-KEY[2] * KEY_RIGHT[1], KEY[2] * KEY_RIGHT[0], KEY[0] * KEY_RIGHT[1] - KEY[1] * KEY_RIGHT[0]];
// LB: the part of the land that the light's picture shows, middle and half of its size
export const LIGHT = `const vec3 KL=${glsl(KEY)},KR=${glsl(KEY_RIGHT)},KU=${glsl(KEY_UP)};uniform vec4 LB;
vec3 fromLight(vec3 l){return vec3((dot(l,KR)-LB.x)/LB.z,(dot(l,KU)-LB.y)/LB.w,-dot(l,KL)/1.8);}`;
/** Whose ground it is: taken, lost, hit, built up. See territory.ts */
export const GROUND = `uniform sampler2D MAP;vec4 ground(vec2 l){return texture(MAP,l/vec2(${(2 * LAND_EDGE).toFixed(3)},${(2 * DEPTH * LAND_EDGE).toFixed(4)})+.5);}`;

/** What stands in the light: only how far away it is */
export const SHADOW_FRAGMENT = `#version 300 es
precision highp float;void main(){}`;
/** What the machines leave in the ground: two ruts from where they were to where they are, in a picture of the land */
export const RUT_VERTEX = `#version 300 es
precision highp float;uniform vec4 FT;uniform float HALF;out float x;
void main(){vec2 d=normalize(FT.zw-FT.xy);x=float(gl_VertexID&1)*2.-1.;vec2 q=((gl_VertexID>>1)==0?FT.xy-d*HALF*.1:FT.zw+d*HALF*.1)+vec2(-d.y,d.x)*x*HALF;gl_Position=vec4(q/vec2(${LAND_EDGE.toFixed(3)},${(DEPTH * LAND_EDGE).toFixed(4)}),0.,1.);}`;
export const RUT_FRAGMENT = `#version 300 es
precision highp float;in float x;uniform vec2 K;out vec4 O;void main(){O=vec4(K.x>0.?K.x:smoothstep(.19,.10,abs(abs(x)-.60))*.8,K.y,0.,1.);}`;

/** A burnt place: black in the middle, with rays to all sides */
export const SCORCH_VERTEX = `#version 300 es
precision highp float;uniform vec4 AT;out vec2 q;void main(){q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;gl_Position=vec4((AT.xy+q*AT.z)/vec2(${LAND_EDGE.toFixed(3)},${(DEPTH * LAND_EDGE).toFixed(4)}),0.,1.);}`;
export const SCORCH_FRAGMENT = `#version 300 es
precision highp float;in vec2 q;uniform vec4 AT;out vec4 O;float h(float x){return fract(sin(x*127.1)*43758.5);}
void main(){float r=length(q),a=atan(q.y,q.x)*2.865+AT.x*900.,i=floor(a),f=fract(a),ray=mix(h(mod(i,18.)),h(mod(i+1.,18.)),f*f*(3.-2.*f));O=vec4(0.,AT.w*(smoothstep(.62,.12,r)+.55*smoothstep(.35+.65*ray,.1,r))*.8,0.,1.);}`;

/** The shots: letters of the code, flying in a bow */
export const SHOT_VERTEX = `${HOLO_VERTEX}
layout(location=0)in vec4 a;layout(location=1)in vec4 b;layout(location=2)in vec4 g;uniform float NOW,SZ,ASP,TAIL;out vec2 uv;out float al,flash,hit;flat out vec4 G;out vec3 w;
// a: from, when; b: to, how long; g: letter, bow, chance, colour. Drawn twice: the letter, and with TAIL the light behind it.
vec3 path(float e){vec3 l=mix(a.xyz,b.xyz,e);l.z+=4.*e*(1.-e)*g.y;return l;}
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);float t=(NOW-a.w)/b.w;G=g;uv=c;w=vec3(0.);al=0.;flash=0.;hit=0.;if(t<0.||t>1.35||(TAIL>.5&&t>1.)){gl_Position=vec4(2.,2.,2.,1.);return;}
  vec3 l=path(min(t,1.));if(t>1.){float q=t-1.;vec3 o=normalize(a.xyz-b.xyz+vec3(fract(g.z*7.)-.5,fract(g.z*13.)-.5,.25)*.09);l+=o*q*.10;l.z+=q*.05-q*q*.16;hit=smoothstep(1.22,1.,t);}
  w=world(l);al=smoothstep(0.,.05,t)*(t>1.?smoothstep(1.35,1.,t):1.);float s=SZ*(t>1.?1.:.55+.45*smoothstep(0.,.2,t));vec4 p=place(w);
  if(TAIL>.5){w=world(path(max(t-.16,0.)));vec4 q=place(w);vec2 d=(p.xy/p.w-q.xy/q.w)*vec2(ASP,1.);d/=max(length(d),1e-5);if(c.y<.5)p=q;p.xy+=(c.x-.5)*vec2(-d.y/ASP,d.x)*s*.22;}
  else{flash=smoothstep(.10,0.,t);if(flash>0.){al=1.;s*=1.15;}p.xy+=(c-.5)*vec2(s/ASP,-s)*1.25;}
  gl_Position=p;}`;

export const SHOT_FRAGMENT = `${HOLO_FRAGMENT}
in vec2 uv;in float al,flash,hit;flat in vec4 G;in vec3 w;uniform sampler2D GL;uniform vec3 SC[5];uniform float TAIL,DIM;
void main(){float k=cut(w)*behind(.02);vec3 col=SC[int(G.w)];
  if(TAIL>.5){float x=(uv.x-.5)*2.;O=safe(vec4(col*uv.y*uv.y*exp(-x*x*5.)*(1.-x*x)*.42*al*k,0.));return;}
  float i=floor(G.x);vec2 c=vec2(mod(i,16.),floor(i/16.));vec4 t=texture(GL,(c+uv)/vec2(16.,6.));float r=length(uv-.5)*2.;
  vec3 muzzle=mix(col,vec3(1.,.66,.26),flash*.85)*((t.r*2.6+t.g*.40)*(1.-flash)+flash*flash*exp(-r*r*16.)*step(r,1.)*2.6);
  muzzle+=vec3(1.,.78,.42)*hit*exp(-r*r*7.)*.42*step(r,1.);
  O=safe(vec4(muzzle*al*k*DIM,0.));}`;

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
in vec2 uv;in vec3 w;uniform vec4 RC;void main(){if(oval(w)>1.06||w.z<TB.y)discard;float x=abs(uv.x-.5)*2.,k=(exp(-x*x*9.)*.5+exp(-x*x*90.))*behind(.05);O=safe(vec4(RC.rgb*k*RC.a*pow(clamp(1.-uv.y,0.,1.),1.3)*smoothstep(0.,.02,uv.y+.02),0.));}`;

export const DUST_COUNT = 260;
export const DUST_VERTEX = `${HOLO_VERTEX}
uniform float PX;out float k;out vec3 w;void main(){float i=float(gl_VertexID);vec3 r=fract(vec3(i*.7549,i*.5698,i*.3247));float z=fract(r.z+T*(.010+.018*r.x)),q=sqrt(r.x)*1.02,a=r.y*6.2831+T*.02;w=vec3(cos(a)*q*TB.x,sin(a)*q*TB.x*${DEPTH.toFixed(3)},TB.y+z*.9);k=smoothstep(0.,.1,z)*smoothstep(1.,.5,z)*(.4+.6*sin(T*1.7+i));gl_Position=place(w);gl_PointSize=PX*(1.+2.*r.z);}`;
export const DUST_FRAGMENT = `${HOLO_FRAGMENT}
in float k;in vec3 w;void main(){vec2 d=gl_PointCoord-.5;O=safe(vec4(AMBER*max(0.,k)*smoothstep(.5,.0,length(d))*.55,0.));}`;

/** Behind a machine that drives: dust that rises and spreads (HOT 0), and what its engine blows out (HOT 1) */
export const TRAIL_COUNT = 14;
export const TRAIL_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT,TU;uniform float PX,HOT;out float k;out vec3 w;
void main(){float i=float(gl_VertexID);vec3 r=fract(vec3(i*.7549,i*.5698,i*.3247)+AT.w*71.);float z=fract(r.z+T*mix(.9,2.6,HOT)*(.7+.6*r.x)),s=sin(T*.7+i*2.4);
  vec2 o=vec2(-.9-z*mix(3.2,.9,HOT),(r.y-.5)*mix(1.3+z*1.3,.34,HOT)+s*.08);vec3 l=AT.xyz+vec3(TU.x*o.x-TU.y*o.y,TU.y*o.x+TU.x*o.y,mix(.12+z*.75,.42+z*.25,HOT))*AT.w;
  w=world(l);k=smoothstep(0.,.10,z)*pow(1.-z,1.4)*(.5+.5*r.x);vec4 c=place(w),e=place(world(l+vec3(0.,0.,AT.w)));gl_Position=c;gl_PointSize=max(2.,PX*abs(e.y/e.w-c.y/c.w)*mix(.55+1.7*z,.22+.35*z,HOT));}`;
export const TRAIL_FRAGMENT = `${HOLO_FRAGMENT}
in float k;in vec3 w;uniform vec3 SC;void main(){float q=cut(w)*behind(.03);vec2 d=gl_PointCoord-.5;float e=max(0.,1.-4.*dot(d,d));O=safe(vec4(SC*k*e*e*q,0.));}`;

// ---------- the room: two pictures of light, the wall screen, the hologram and its image in the glass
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

// ---------- fire and smoke: films of a simulation, one picture per moment, always turned to the camera
const FILMS = `uniform highp sampler2DArray FILM;vec4 still(vec2 u,float n,float film){vec2 c=vec2(mod(n,8.),floor(n/8.)),q=(c+clamp(u,.004,.996))/8.;vec3 a=texture(FILM,vec3(q,film*2.)).rgb;return vec4(a*a*vec3(.18,.50,.42),texture(FILM,vec3(q,film*2.+1.)).r);}`;
export const FILM_VERTEX = `${HOLO_VERTEX}
layout(location=0)in vec4 a;layout(location=1)in vec4 b;layout(location=2)in vec4 c;uniform float ASP;out vec2 uv;out vec3 w;flat out vec4 B,C;
// a: place, size; b: age, film, chance, heat; c: colour of the smoke, how thick
void main(){vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1);B=b;C=c;uv=vec2(b.z<.5?q.x:1.-q.x,q.y);float wide=a.w*(b.y<.5?4.1:3.4);vec4 m=place(world(a.xyz)),r=place(world(a.xyz+vec3(wide*.5,0.,0.)));float s=abs(r.x/r.w-m.x/m.w);
  // the film's camera looks down on the blast: its ground is a little above the lower edge. In the glass everything is upside down
  w=world(a.xyz+vec3((q.x-.5)*wide,0.,(.80-q.y)*wide*.9));vec2 o=vec2((q.x-.5)*2.*s,(.80-q.y)*2.*s*ASP*(MIR>0.?-1.:1.));gl_Position=vec4(m.xy+o*m.w,m.zw);}`;
export const FILM_FRAGMENT = `${HOLO_FRAGMENT}
${FILMS}in vec2 uv;in vec3 w;flat in vec4 B,C;
void main(){if(oval(w)>1.10)discard;float n=B.x*63.,i=floor(n);vec4 t=mix(still(uv,i,B.y),still(uv,min(i+1.,63.),B.y),n-i);vec2 rim=min(uv,1.-uv);t*=smoothstep(0.,.07,min(rim.x,rim.y));if(t.a<.003)discard;
  // the fire: white hot, orange, dark red. How hot it is comes from the simulation
  float e=t.r*sqrt(t.r)*B.w*(B.y<.5?16.:15.);vec3 fire=vec3(e*2.0,e*.36+e*e*.26,e*.008+e*e*e*.014)*(B.y<.5?mix(3.4,1.5,smoothstep(0.,.22,B.x)):1.7);
  float k=C.w*behind(.045)*smoothstep(TB.w,TB.w-.3,w.z);vec3 smoke=C.rgb*(t.g*vec3(1.,.85,.66)*4.4+t.b*vec3(.62,.74,.92)*1.1+t.a*vec3(1.,.50,.10)*B.w*smoothstep(.22,.0,B.x)*.22);
  O=safe(vec4((smoke+fire)*k,t.a*k));}`;

/** Sparks and splinters of a blast: they fly out, fall, and draw a streak */
export const SPARKS = 46;
export const SPARK_VERTEX = `${HOLO_VERTEX}
uniform vec4 AT;uniform vec3 AG;uniform float ASP;out vec2 uv;out vec3 w;out float hot;
// AG: age in seconds, how long it lasts, chance
vec3 fly(vec3 d,float t){return AT.xyz+(d*(1.-exp(-t*3.2))*1.05+vec3(0.,0.,-1.15*t*t))*AT.w*2.6;}
void main(){float i=float(gl_InstanceID);vec3 r=fract(vec3(i*.7549,i*.5698,i*.3247)+AG.z*vec3(7.,13.,29.));vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1);uv=q;float a=r.x*6.2831853,life=AG.y*(.45+.55*r.z),t=AG.x;vec3 d=vec3(cos(a)*(.35+r.y),sin(a)*(.35+r.y),.75+1.5*r.z)*(.55+.75*fract(r.y*9.));hot=1.-t/life;
  if(hot<0.){gl_Position=vec4(2.,2.,2.,1.);w=vec3(0.);return;}vec3 l=fly(d,t),o=fly(d,max(0.,t-.034));if(l.z<AT.z-AT.w*.3){gl_Position=vec4(2.,2.,2.,1.);w=vec3(0.);return;}
  w=world(l);vec4 p=place(w),e=place(world(o)),u=place(world(l+vec3(AT.w,0.,0.)));vec2 g=(p.xy/p.w-e.xy/e.w)*vec2(ASP,1.);g/=max(length(g),1e-5);float s=abs(u.x/u.w-p.x/p.w)*ASP*mix(.006,.019,r.z*r.z);if(q.y<.5)p=e;p.xy+=(q.x-.5)*2.*vec2(-g.y/ASP,g.x)*max(s,.0008)*p.w;gl_Position=p;}`;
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
