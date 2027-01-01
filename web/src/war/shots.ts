/**
 * What the crew fires: shells, rounds of a small cannon, and rockets. Three drawings of the same
 * shot, and all of them work out its place from the same path: its body, which is solid, then what
 * burns on it, and the smoke that it leaves behind.
 */
import { HOLO_FRAGMENT, HOLO_VERTEX } from './shaders';
import { LIT } from './surface';
import { SHOT } from './units';

/** Seconds that the smoke of a rocket stays */
export const SMOKE_STAYS = 1.9;

// a: from, when; b: to, how long; g: what it is, bow, chance, colour. SZ: half the length of a tank
const PATH = `layout(location=0)in vec4 a;layout(location=1)in vec4 b;layout(location=2)in vec4 g;uniform float NOW,SZ,ASP;
bool rocket(){return g.x>${SHOT.rocket - 0.5};}bool small(){return g.x>${SHOT.round - 0.5}&&!rocket();}
// a rocket starts slowly and gets faster, and no two fly quite the same way
vec3 path(float t){float e=rocket()?t*(.42+.58*t):t;vec3 l=mix(a.xyz,b.xyz,e);l.z+=4.*e*(1.-e)*g.y;if(rocket()){vec2 d=normalize(b.xy-a.xy);float q=e*(1.-e);l.xy+=vec2(-d.y,d.x)*q*((g.z-.5)*.075+.010*sin(t*17.+g.z*40.));l.z+=q*.012*sin(t*13.+g.z*70.);}return l;}
vec3 way(float t){return normalize(path(t+.01)-path(t-.01));}
const vec4 OUT=vec4(2.,2.,2.,1.);
`;

const NOISE = `float soft(vec2 p){vec2 i=floor(p),f=p-i;f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);}
`;
const SIDES = 10;
const RINGS = 9;
const FINS = 4;
export const BODY_VERTICES = RINGS * SIDES * 6 + FINS * 6;
/** A body of revolution, and four fins for a rocket */
export const BODY_VERTEX = `${HOLO_VERTEX}
${PATH}out vec3 w,N,lp;out float s;flat out float kind;flat out vec3 tint;uniform vec3 SC[5];
//                          tail                                                  tip
const float AT1[10]=float[10](0.,.05,.10,.14,.56,.66,.76,.86,.95,1.),R1[10]=float[10](.78,.96,1.03,.96,.96,.90,.74,.50,.24,0.);
const float AT2[10]=float[10](0.,.03,.07,.09,.70,.73,.80,.88,.95,1.),R2[10]=float[10](.55,.78,.78,1.,1.,1.,.90,.64,.34,0.);
void main(){float t=(NOW-a.w)/b.w;kind=g.x;tint=SC[int(g.w)];w=lp=vec3(0.);N=vec3(0.,0.,1.);s=0.;gl_Position=OUT;if(t<0.||t>=1.||small())return;
  bool big=rocket();float L=SZ*(big?.98:.50),R=SZ*(big?.072:.076);vec3 d=way(t),u=normalize(cross(vec3(0.,0.,1.),d)),v=cross(d,u),o=path(t);float turn=g.z*9.+(NOW-a.w)*(big?5.:0.);
  int i=gl_VertexID,body=${RINGS * SIDES * 6};vec3 l;
  if(i<body){int q=i/6,k=i%6;ivec2 c=ivec2(q%${SIDES},q/${SIDES})+ivec2(k==1||k==2||k==4?1:0,k==2||k==4||k==5?1:0);float h=float(c.x)/${SIDES.toFixed(1)}*6.2831853+turn;int j=c.y,m=max(j-1,0),n=min(j+1,9);
    float r=big?R2[j]:R1[j],x=big?AT2[j]:AT1[j],slope=big?(R2[n]-R2[m])/(AT2[n]-AT2[m]):(R1[n]-R1[m])/(AT1[n]-AT1[m]);vec3 e=u*cos(h)+v*sin(h);s=x;l=o+d*(x-.5)*L+e*r*R;N=normalize(e-d*slope*R/L);}
  else{if(!big)return;int q=(i-body)/6,k=(i-body)%6;vec2 c=vec2(k==1||k==2||k==4?1.:0.,k==2||k==4||k==5?1.:0.);float h=float(q)*1.5707963+turn;vec3 e=u*cos(h)+v*sin(h);s=.02;l=o+d*(mix(.0,.15-.10*c.y,c.x)-.5)*L+e*R*mix(.8,2.9,c.y);N=normalize(cross(d,e));}
  lp=l;w=world(l);gl_Position=place(w);}`;
export const BODY_FRAGMENT = `${HOLO_FRAGMENT}
${LIT}in vec3 w,N,lp;in float s;flat in float kind;flat in vec3 tint;
void main(){float k=cut(w);vec3 n=normalize(N),v=normalize(toLand(EYE-w));if(dot(n,v)<0.)n=-n;bool big=kind>${SHOT.rocket - 0.5};vec3 col;float ro=.42,me=.8;
  if(big){col=mix(vec3(.50,.50,.44),vec3(.035,.035,.04),step(.80,s)+step(s,.055));col=mix(col,tint*.55,step(.70,s)*step(s,.755));me=.15;}
  else{col=mix(vec3(.16,.155,.14),vec3(.72,.33,.12),step(.08,s)*step(s,.145));col=mix(col,vec3(.50,.36,.14),step(s,.05));}
  vec3 c=light(lp,n,v,col,ro,me,lit(lp,.0009),1.,0.);c+=vec3(1.,.42,.10)*(big?2.6:3.4)*smoothstep(big?.10:.30,0.,s);O=safe(vec4(air(c,w,1.)*k,k));}`;

/** What burns: the streak of light behind it, the glow at its tail, and the flash at the barrel */
export const BURN_VERTICES = 18;
export const BURN_VERTEX = `${HOLO_VERTEX}
${PATH}out vec2 uv;out vec3 w;flat out vec4 G;flat out float k,part,age;
void main(){float t=(NOW-a.w)/b.w;int i=gl_VertexID%6;vec2 c=vec2(i==1||i==2||i==4?1.:0.,i==2||i==4||i==5?1.:0.);part=float(gl_VertexID/6);uv=c;G=g;k=0.;age=NOW-a.w;w=vec3(0.);gl_Position=OUT;if(t<0.)return;
  bool big=rocket(),thin=small();float wide,lasts=big?.24:thin?.05:.11;vec3 l,o;
  if(part<.5){if(t>=1.)return;float back=(big?.055:thin?.055:.075)/b.w;vec3 d=way(t);l=path(t)-d*SZ*(big?.47:.2);o=path(max(0.,t-back))-d*SZ*(big?.47:0.);wide=big?.20:thin?.060:.105;k=smoothstep(0.,.03,t);}
  else if(part<1.5){if(t>=1.)return;l=path(t)-way(t)*SZ*(big?.50:.2);o=l;wide=big?.95:thin?.28:.50;k=smoothstep(0.,.05,t)*(big?.9+.1*sin(NOW*90.+g.z*50.):1.);}
  else{if(age>lasts)return;float q=age/lasts;k=(1.-q)*(1.-q);vec3 d=way(.011);l=a.xyz+d*SZ*(big?.0:thin?.55:1.75)*(.55+.45*q);o=a.xyz-d*SZ*(big?1.1:.12);wide=big?.75:thin?.30:.80;}
  w=world(l);vec4 p=place(w),e=place(world(o)),r=place(world(l+vec3(SZ,0.,0.)));float s=max(abs(r.x/r.w-p.x/p.w)*ASP*wide,part<.5?.0016:0.);vec2 f=(p.xy/p.w-e.xy/e.w)*vec2(ASP,1.);
  if(part>.5&&part<1.5){p.xy+=(c*2.-1.)*vec2(s/ASP,s)*p.w;gl_Position=p;return;}
  f=length(f)<1e-5?vec2(0.,1.):normalize(f);if(c.y<.5){p=e;w=world(o);}p.xy+=(c.x*2.-1.)*vec2(-f.y/ASP,f.x)*s*p.w;gl_Position=p;}`;
export const BURN_FRAGMENT = `${HOLO_FRAGMENT}
${NOISE}in vec2 uv;in vec3 w;flat in vec4 G;flat in float k,part,age;uniform vec3 SC[5];
void main(){float q=cut(w)*behind(.012);float x=uv.x*2.-1.,y=uv.y;bool big=G.x>${SHOT.rocket - 0.5},thin=!big&&G.x>${SHOT.round - 0.5};vec3 own=SC[int(G.w)],hot=vec3(1.,.56,.17),c;
  if(part<.5){float f=big?smoothstep(0.,.75,y):y*y;c=(mix(hot,own,big?0.:.30)*exp(-x*x*(big?4.:3.5))*(big?2.2:1.5)+vec3(1.,.86,.62)*exp(-x*x*22.)*(big?5.5:thin?5.:7.))*f*(1.-x*x);}
  else if(part<1.5){float r=length(uv*2.-1.);c=mix(hot,own,big?0.:.25)*(exp(-r*r*7.)*(big?.50:.30)+exp(-r*r*60.)*(big?2.2:1.))*smoothstep(1.,.7,r);}
  else{// the flame out of a barrel: a tongue with torn edges, and a short one to each side
    float n=soft(vec2(x*2.2+G.z*70.,y*4.5-age*30.)),m=soft(vec2(x*5.+G.z*30.,y*11.-age*40.)),e;
    if(big)e=exp(-x*x*6.)*smoothstep(1.,.5,y)*smoothstep(0.,.4,y)*.5;
    else{float r=(.10+.34*sin(pow(clamp(y,0.,1.),.62)*3.1416))*(.62+.60*n);e=smoothstep(1.,.15,abs(x)/r)*smoothstep(1.,.45,y+(m-.5)*.45)*smoothstep(0.,.03,y);e=max(e,smoothstep(1.,0.,abs(y-.10-abs(x)*.20)/(.055*(.5+n)))*smoothstep(.66,.20,abs(x))*(thin?0.:.8));}
    c=vec3(1.,.36,.07)*e*2.3+vec3(1.,.66,.25)*e*e*2.4+vec3(1.,.90,.66)*pow(e,5.)*2.6;}
  O=safe(vec4(c*k*q,0.));}`;

const STEPS = 30;
export const WAKE_VERTICES = (STEPS + 1) * 2;
/** The smoke behind it: a band along the path that widens, drifts and comes apart */
export const WAKE_VERTEX = `${HOLO_VERTEX}
${PATH}out vec3 w;out vec2 uv,sun;out float old,far1;flat out float seed,big;
void main(){float t=(NOW-a.w)/b.w;uv=sun=vec2(0.);old=1.;far1=0.;seed=g.z;big=rocket()?1.:0.;w=vec3(0.);gl_Position=OUT;float stays=big>.5?${SMOKE_STAYS.toFixed(2)}:.34;if(t<0.||small()||NOW-a.w>b.w+stays)return;
  float head=min(t,1.),e=float(gl_VertexID>>1)/${STEPS.toFixed(1)},x=float(gl_VertexID&1)*2.-1.;e=head*e;float age=(t-e)*b.w;old=age/stays;
  float free=max(0.,age-.05);vec3 l=path(e),d=way(clamp(e,.01,.99));vec3 o=vec3(sin(e*9.+seed*40.),cos(e*7.+seed*25.),.5*sin(e*11.+seed*60.))*.0042*free+vec3(.0065,.0030,.0080)*free;
  l+=o*big;if(big>.5)l-=d*SZ*.5*smoothstep(.04,0.,age);float wide=big>.5?.085+.46*sqrt(free)+.12*free:.035+.20*sqrt(free);
  w=world(l);vec4 p=place(w),q=place(world(l+d*.004)),r=place(world(l+vec3(SZ,0.,0.)));vec2 f=(q.xy/q.w-p.xy/p.w)*vec2(ASP,1.);f=length(f)<1e-6?vec2(0.,1.):normalize(f);vec2 side=vec2(-f.y,f.x);float s=abs(r.x/r.w-p.x/p.w)*ASP*wide;
  // where the lamp is, seen from across the band: left, a little in front, above
  sun=vec2(dot(side,normalize(vec2(-.78,.62))),0.);uv=vec2(x,length(path(e)-a.xyz)/SZ);far1=smoothstep(0.,.10,head-e);p.xy+=x*side*vec2(1./ASP,1.)*s*p.w;gl_Position=p;}`;
export const WAKE_FRAGMENT = `${HOLO_FRAGMENT}
in vec3 w;in vec2 uv,sun;in float old,far1;flat in float seed,big;
${NOISE}void main(){float q=cut(w)*behind(.03),x=uv.x,y=uv.y*2.3+seed*50.;if(old>=1.)discard;
  float n=soft(vec2(x*1.5+seed*9.,y))*.52+soft(vec2(x*3.1+4.+old*2.,y*2.1))*.30+soft(vec2(x*6.3,y*4.7+old*3.))*.18;
  // round: thick in the middle, ragged at the edge, and with age it comes apart
  float body=sqrt(max(0.,1.-x*x)),d=smoothstep(.20+.50*old,.58+.46*old,body*(.25+1.45*n))*mix(1.,smoothstep(.05,1.5,uv.y+(n-.5)*1.6),big),a=d*pow(1.-old,1.1)*(big>.5?.92:.40);
  float lamp=clamp(.58+.42*(x*sun.x)+(n-.5)*1.5,0.,1.);vec3 c=mix(vec3(.175,.170,.168),vec3(.98,.89,.75),lamp*lamp*(3.-2.*lamp));c+=vec3(1.,.40,.09)*big*smoothstep(.055,0.,old)*1.1;
  O=safe(vec4(c*a*q,a*q));}`;
