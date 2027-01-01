/**
 * The shaders for everything solid on the land: the ground, the machines and the fortress, and what
 * grows and lies around. One light for all of them: the sun with its shadows, the soft light of the
 * sky, and up to LIGHTS small lamps that come and go with flashes, fires and explosions.
 */
import { CORE, LAND_EDGE, WEAR_FAR } from './land';
import { GROUND, HOLO_FRAGMENT, HOLO_VERTEX, LIGHT, SKY } from './shaders';
import { UNIT } from './theatre';

export const LIGHTS = 12;
/** The kinds of ground, in the order of room/ground-N-*.avif */
export const GROUNDS = ['soil', 'grass', 'rock', 'road', 'concrete', 'ash'] as const;

export const LIT = `${LIGHT}${SKY}uniform highp sampler2DShadow SDW;uniform vec2 RO,CC;uniform vec3 AU,AD,SEE;uniform vec4 PL[${LIGHTS}];uniform vec3 PC[${LIGHTS}];uniform int PN;
// AU, AD: soft light from above and from below. CC: clouds, the half size of a dot in the sun's picture. SEE: from where on the air thickens, how fast, and how much at most
vec3 toLand(vec3 q){return vec3(RO.x*q.x+RO.y*q.y,-RO.y*q.x+RO.x*q.y,q.z);}
// noise and its slope
vec3 rough(vec2 p){vec2 i=floor(p),f=p-i,u=f*f*f*(f*(f*6.-15.)+10.),du=30.*f*f*(f*(f-2.)+1.);float a=hash(i),b=hash(i+vec2(1.,0.)),c=hash(i+vec2(0.,1.)),d=hash(i+vec2(1.,1.)),e=a-b-c+d;return vec3(a+(b-a)*u.x+(c-a)*u.y+e*u.x*u.y-.5,du*(vec2(b-a,c-a)+e*u.yx));}
// clouds pass between the sun and the land
float cloud(vec2 p){p+=vec2(T*.0062,T*.0027);float n=rough(p*2.6).x+.5*rough(p*5.6+3.).x+.25*rough(p*11.5+9.).x;return 1.-CC.x*smoothstep(.0,.40,n);}
// how much of the sun gets here, 0 to 1. Soft at the edge of its picture, where nobody knows
float lit(vec3 l,float soft){vec3 q=fromLight(l)*.5+.5;vec2 b=min(q.xy,1.-q.xy);float e=smoothstep(.002,.05,min(b.x,b.y));if(e<=0.)return 1.;vec2 d=max(vec2(soft*.5)/LB.zw,vec2(CC.y));float s=0.;for(int y=0;y<4;y++)for(int x=0;x<4;x++)s+=texture(SDW,vec3(q.xy+(vec2(x,y)-1.5)*.667*d,q.z));return mix(1.,s/16.,e);}
// what a surface sees around it: the ground below, the sky above, and on the table a row of lamps
vec3 room(vec3 d,float ro){float s=mix(.10,.9,ro);return mix(AD,AU,smoothstep(-.35-s*.3,.45+s*.3,d.z))+(vec3(1.,.90,.74)*.55*(1.-OUT)*(1.-.75*ro)*smoothstep(.16+s*.5,.0,abs(d.z-.42))+HZ*.34*(1.-.55*ro)*smoothstep(.30+s*.5,.0,abs(d.z-.06)))*smoothstep(-.9,.6,dot(d.xy,KL.xy));}
// what a surface scatters and mirrors of one light
vec3 from(vec3 n,vec3 v,vec3 L,vec3 a,vec3 f0,float ro){float nl=dot(n,L);if(nl<=0.)return vec3(0.);vec3 h=normalize(L+v);float nh=max(dot(n,h),0.),nv=max(dot(n,v),.03),q=ro*ro,k=(ro+1.)*(ro+1.)*.125,d=nh*nh*(q*q-1.)+1.;vec3 F=f0+(1.-f0)*pow(1.-max(dot(v,h),0.),5.);
  return (a*(1.-F)+F*min(q*q/(d*d)*.25/((nl*(1.-k)+k)*(nv*(1.-k)+k)),24.))*nl;}
// shade deeper and cooler, light a little warmer
vec3 grade(vec3 c){float y=dot(c,vec3(.2126,.7152,.0722));c=max(mix(vec3(y),c,1.14),0.);return c*mix(vec3(.66,.72,.84),vec3(1.08,1.05,1.),smoothstep(.0,.30,y));}
// the air between the eye and what is far away, and the end of the land
vec3 air(vec3 c,vec3 w,vec3 l,float sh){float far=length(EYE-w)/(TB.x*FO.w),f=1.-exp(-pow(max(0.,far-SEE.x)/SEE.y,1.6));f*=SEE.z*mix(1.,exp(-max(0.,l.z)*3.5),.6);f=max(f,OUT*smoothstep(${(LAND_EDGE * 0.72).toFixed(3)},${(LAND_EDGE * 0.985).toFixed(3)},length(l.xy)));vec3 d=normalize(w-EYE);float s=max(0.,dot(toLand(d),KL));return mix(c,HZ*(.80+.20*sh)+SUN*.03*pow(s,7.),f);}
// everything together. a: colour, ro: how rough, me: how much metal, sh: the sun here, ao: how open it lies, thin: light comes through it
vec3 light(vec3 l,vec3 n,vec3 v,vec3 a,float ro,float me,float sh,float ao,float thin){vec3 f0=mix(vec3(.04),a,me),c=a*(1.-me),o=c*room(n,1.)*ao;float nv=max(dot(n,v),0.);
  vec3 F=f0+(max(vec3(1.-ro),f0)-f0)*pow(1.-nv,5.);o+=F*room(reflect(-v,n),ro)*ao;o+=SUN*sh*(from(n,v,KL,c,f0,ro)+c*thin*(.35+.35*max(0.,dot(n,-KL))));
  for(int i=0;i<PN;i++){vec3 d=PL[i].xyz-l;float q=dot(d,d)/(PL[i].w*PL[i].w);if(q<1.){float f=(1.-q*q)*(1.-q*q)/(1.+24.*q);o+=PC[i]*f*mix(.4,1.,ao)*(from(n,v,normalize(d),c,f0,max(ro,.3))+c*.10);}}
  return grade(o);}
`;

export const LAND_VERTEX = `${HOLO_VERTEX}
layout(location=0)in vec3 p;layout(location=1)in vec3 n;layout(location=2)in vec2 r;layout(location=3)in vec3 b;
out vec3 l,w,N,bake;out vec2 rd;
void main(){l=p;w=world(p);N=n;rd=r;bake=b;gl_Position=place(w);}`;

// GA, GB: two colours for each kind of ground. MX: how much grass, ash and snow, and what flows here (1 water, 2 lava). LQ: its colour where it is deep, and its height
export const LAND_FRAGMENT = `${HOLO_FRAGMENT}
${LIT}in vec3 l,w,N,bake;in vec2 rd;uniform float SW;uniform sampler2D TRK,WEAR;uniform highp sampler2DArray GC,GN;uniform vec3 GA[6],GB[6];uniform vec4 MX,LQ;${GROUND}
const float U=${UNIT.toFixed(4)};
float line(float x,float f){return 1.-smoothstep(.42,1.15,abs(fract(x-.5)-.5)/max(f,1e-4));}
vec3 sumC=vec3(0.),sumN=vec3(0.);float sumK=0.,tone=.5;
// one kind of ground. Two looks at the same picture, turned and in another size, so that nobody sees it repeat
void lay(float k,int id,vec2 u,float m,float size){if(k<.01)return;float f=float(id);u*=size;vec2 dx=dFdx(u),dy=dFdy(u);const mat2 R=mat2(.8,.6,-.6,.8);vec2 q=R*u*.57+.37;
  vec3 a=textureGrad(GC,vec3(u,f),dx,dy).rgb,b=textureGrad(GN,vec3(u,f),dx,dy).rgb,c=textureGrad(GC,vec3(q,f),R*dx*.57,R*dy*.57).rgb,d=textureGrad(GN,vec3(q,f),R*dx*.57,R*dy*.57).rgb;
  float e=smoothstep(-.10,.10,m+(d.b-b.b)*.5);vec3 g=mix(b,vec3((d.rg*2.-1.)*R*.5+.5,d.b),e);k*=.22+g.b;k*=k*k;sumC+=k*mix(a,c,e)*mix(GA[id],GB[id],tone);sumN+=k*vec3(g.rg*2.-1.,g.b);sumK+=k;}
void main(){float k=cut(w),px=max(length(dFdx(l.xy)),length(dFdy(l.xy)));vec2 cu=l.xy/${(2 * CORE).toFixed(4)}+.5;float core=smoothstep(${CORE.toFixed(3)},${(CORE - 0.04).toFixed(3)},max(abs(l.x),abs(l.y)));
  vec3 tq=clamp(ground(l.xy).rgb,0.,2.)*core;vec4 wr=texture(WEAR,cu)*core;vec2 trk=texture(TRK,cu).rg*core;
  vec3 n=normalize(N),v=normalize(toLand(EYE-w));
  float m0=rough(l.xy*9.).x+.5*rough(l.xy*23.+5.).x,m1=rough(l.xy*41.).x+.5*rough(l.xy*97.).x,m2=rough(l.xy*2.4+2.7).x,damp=smoothstep(.02,.40,rough(l.xy*3.6+11.).x),steep=1.-n.z;
  // how far it is to the middle of a road and to the foot of a wall, in the measure of the models
  float dr=min(abs(rd.x)/U,wr.g>.004?(1.-wr.g)*${WEAR_FAR.toFixed(1)}:9.),dw=wr.r>.004?(1.-wr.r)*${WEAR_FAR.toFixed(1)}:9.;
  float above=(l.z-LQ.w)/U,deep=bake.z/U,flows=step(.5,MX.w),wet=flows*smoothstep(.0,.07,deep)*smoothstep(.45,.8,N.z),shore=flows*(1.-wet)*smoothstep(.62,.04,above+m1*.16);
  // which ground lies here
  float cliff=clamp(smoothstep(.055,.19,steep+m1*.045)+bake.y*smoothstep(-.35,.25,m0+m1*.4),0.,1.),way=smoothstep(2.15,1.45,dr+m1*.55+m0*.3)*(1.-.5*cliff),skirt=smoothstep(2.3,.25,dw+m1*.7+m0*.3);
  float slab=wr.b*(1.-way)*max(smoothstep(-.34,.02,m0*.9+.10+m2*.5),smoothstep(1.5,.9,dw)*.8),out1=1.-wr.b;
  float lawn=MX.x*smoothstep(.98-MX.x,1.34-MX.x,.62+m0*.42+m2*.55+damp*.24)*(1.-cliff)*(1.-way)*(1.-slab)*mix(.28,1.,out1)*(1.-skirt*.72)*(1.-shore);
  float burnt=clamp(trk.g*1.4+tq.y*.55*(1.+m1)+MX.y*smoothstep(-.30,.30,m0*.7+m2)*(1.-.7*slab)*(1.-.6*way),0.,1.);
  tone=clamp(.5+m0*.62+m2*.75,0.,1.);float rest=(1.-way)*(1.-slab);vec2 u=l.xy*15.2;
  lay(max(.02,rest*(1.-cliff)*(1.-.88*lawn))*(1.-.8*burnt),0,u,m1,1.);lay(rest*lawn*(1.-burnt),1,u,m1,2.7);float wall=rest*cliff*(1.-.5*burnt),over=smoothstep(.45,.80,n.z),side=smoothstep(-.25,.25,abs(n.x)-abs(n.y));
  // rock from above, and on steep walls from the side, or it would be drawn out into stripes
  lay(wall*over,2,u,m1,.72);lay(wall*(1.-over)*side,2,l.yz*15.2,m1,.72);lay(wall*(1.-over)*(1.-side),2,l.xz*15.2,m1,.72);
  lay(way*(1.-.5*burnt),3,u,m1,1.25);lay(way*.42*smoothstep(.15,-.25,m0),0,u.yx,m1,1.1);lay(slab*(1.-.5*burnt),4,u.yx,-1.,1.25);lay(burnt,5,u,m1,1.2);
  vec3 a=sumC/sumK,g=sumN/sumK;float h=g.z;
  a*=.84+.34*clamp(m0+.5,0.,1.);a=mix(a,a*vec3(.72,.78,.70),damp*(1.-way)*(1.-slab)*(1.-shore)*(.35+.65*MX.x));
  // what people leave: earth and dirt at the foot of everything, oil where machines stand, and the marks of wheels
  a=mix(a,a*vec3(.66,.58,.50),skirt*(.50+.25*m1));a=mix(a,a*vec3(.62,.60,.58),wr.b*smoothstep(.16,.42,m0+m1*.35)*.7);a*=1.-.35*smoothstep(.55,.0,dw)*core;
  float rut=max(trk.r,wr.a*(.62+.5*m1))*(1.-wet);a*=1.-.40*rut;a=mix(a,a*1.20,way*smoothstep(.9,.2,dr)*.5);
  // joints between the slabs
  vec2 jt=abs(fract(l.xy/(4.*U)+.5)-.5)*4.*U;float joint=smoothstep(.0012,.0004,min(jt.x,jt.y))*slab*smoothstep(.0035,.001,px);a*=1.-.5*joint;
  // snow lies on what is flat, and not where somebody drives
  float sn=MX.z*smoothstep(.62,.86,n.z+m1*.05)*(1.-way*(.55+.45*smoothstep(-.1,.35,m1+m0*.5)))*(1.-.85*rut)*(1.-skirt*(.35+.5*m1))*(1.-slab*smoothstep(-.34,.16,m0+m1*.4))*(1.-shore*.8)*(1.-clamp(trk.g*1.5,0.,1.));
  sn=clamp(sn*smoothstep(.0,.35,sn+h*.45),0.,1.);a=mix(a,vec3(.60,.645,.71)*(.90+.16*m0+.10*h),sn);
  a=mix(a,a*.52,shore*(1.-MX.z*.5)*step(MX.w,1.5));
  vec2 tilt=g.xy*(1.-.4*rut)*(1.-.72*sn);n=normalize(vec3(n.xy/max(n.z,.2)+tilt*mix(1.15,.85,way)+sn*rough(l.xy*60.).yz*.03,1.));
  float shade=lit(l+vec3(0.,0.,.0008)+n*.0004,.0016)*cloud(l.xy),occ=mix(.45,1.,clamp(bake.x,0.,1.))*mix(.70,1.,smoothstep(.05,.45,h))*(1.-.35*smoothstep(1.1,.0,dw)*core);
  float ro=mix(mix(.94,.80,way),.68,sn);ro=mix(ro,.38,shore*step(MX.w,1.5)*.8);vec3 c=light(l,n,v,a,ro,0.,shade,occ,sn*.12);c+=a*SUN*.06*occ*steep; // walls get light back from the ground across
  if(wet>.004&&MX.w<1.5){// water: waves that run against each other, the sky in them, the ground that shines through, foam at the shore
    vec2 q=l.xy*vec2(1.,1.25);vec3 w1=rough(q*58.+vec2(T*.30,T*.13)),w2=rough(q.yx*104.-vec2(T*.27,T*.35)),w3=rough(q*290.+vec2(-T*.6,T*.5));float near=smoothstep(.010,.002,px);vec2 sl=(w1.yz*.036+w2.zy*.030)*mix(.5,1.,near)+w3.yz*.016*near;vec3 m=normalize(vec3(-sl*.8,1.));
    float dp=clamp(deep/1.7,0.,1.),fr=.03+.97*pow(1.-max(dot(m,v),0.),5.);vec3 body=mix(a*.5*vec3(.62,.86,.80),LQ.rgb,smoothstep(0.,.8,dp)*.9+.1);
    vec3 r=reflect(-v,m);r.z=abs(r.z);vec3 up=mix(room(r,.08),sky(r,KL,CC.x,T),max(OUT,.5));vec3 y=body*(AU*1.3+SUN*.30*shade)*(.9+.4*w1.x)+up*fr*.95+SUN*shade*pow(max(dot(r,KL),0.),160.)*2.6;
    float edge=smoothstep(.34,.02,deep+w1.x*.16+.06*sin(T*.8+l.x*40.))*smoothstep(.0,.10,deep),foam=edge*smoothstep(.0,.34,w2.x+w3.x*.8+edge*.22);y+=vec3(.75,.80,.80)*foam*(.05+.06*SUN.g*shade);
    for(int i=0;i<PN;i++){vec3 e=PL[i].xyz-l;float f=max(0.,1.-dot(e,e)/(PL[i].w*PL[i].w));y+=PC[i]*f*f*(.02+.5*pow(max(dot(r,normalize(e)),0.),40.));}c=mix(c,y,smoothstep(0.,.5,wet));}
  if(MX.w>1.5){// lava: a dark crust that drifts, and the glow in its cracks and along its banks
    vec2 q=l.xy*26.+vec2(T*.05,-T*.035);vec2 o=vec2(rough(q*.7).x,rough(q*.7+7.).x)*1.3;float c1=abs(rough(q+o).x),c2=abs(rough(q*2.3-o+3.).x),crack=smoothstep(.15,.0,c1)+.55*smoothstep(.12,.0,c2),hot=clamp(crack+.45*smoothstep(.9,.1,deep)*wet,0.,1.5)*(.8+.2*sin(T*.9+m2*20.));
    vec3 y=vec3(.030,.022,.020)*(AU+SUN*.3*shade)+mix(vec3(1.3,.07,.004),vec3(3.2,.85,.10),clamp(hot*hot,0.,1.))*hot*1.7;c=mix(c,y,smoothstep(0.,.6,wet));
    c+=vec3(1.,.20,.025)*(1.-wet)*smoothstep(.60,-.1,above+m1*.12)*(.20+.35*a.r/.1)*(.85+.15*sin(T*.9+m2*20.));}
  // what the table itself draws on the land: whose it is, the heights near the rim, the wave of a fall
  vec3 col=mix(mix(AMBER,MINT,min(1.,tq.x)),PINK,min(1.,tq.y));float z=l.z/.0132,fz=fwidth(z),c1=line(z,fz)*smoothstep(.9,.35,fz),z4=z*.25,c5=line(z4,fwidth(z4))*smoothstep(.85,.3,fwidth(z4)),rimmed=smoothstep(.80,1.03,oval(w)),holo=1.-OUT;
  c*=1.-.72*rimmed;c+=holo*col*(c1*.35+c5*.8)*(.006+.34*rimmed*smoothstep(.25,.8,n.z))*(1.-wet*.7);c+=a*(MINT*min(1.,tq.x)*.34+PINK*min(1.,tq.y)*.35)*(.25+.75*shade)*(1.-wet)*(1.-.5*sn);
  float sw=fract(rd.y*.22-SW/6.2831853);c+=holo*col*pow(sw,14.)*smoothstep(1.,.97,sw)*(.015+.08*c1)*step(abs(rd.x),8.);c+=vec3(1.,.85,.6)*tq.z*.03*(1.-wet)+col*wave(l.xy)*(.30+.7*c1);
  float hd=length(l.xy-HV.xy),fd=fwidth(hd);c+=vec3(1.,.9,.6)*HV.w*(smoothstep(.003+fd,.0,abs(hd-HV.z))*1.2+.05*step(hd,HV.z));
  c=air(c,w,l,shade);c+=AMBER*rim(w)*.48*(.08+.92*smoothstep(.25,.8,n.z))+AMBER*born(w)*1.6;O=safe(vec4(c*k,k*mix(.97,1.,OUT)));}`;

/** The corner of a model */
const CORNER = `layout(location=0)in vec4 p;layout(location=1)in vec2 t;layout(location=2)in vec4 n;layout(location=3)in vec4 e;`;
/** Every machine and every part of the fortress. a: place and size. b: turn of the whole and of its moving part, as cos and sin. c: how wide, how far its front goes down, chance, how far its moving part has sunk. s: taken, lost, hit, shot to pieces. o: colour, and 0 = fortress, 1 = machine */
const PIECE = `layout(location=4)in vec4 a;layout(location=5)in vec4 b;layout(location=6)in vec4 c;`;
/** PV: the line the moving part turns around, and the size of the numbers */
const TURNED = `vec3 q=p.xyz*PV.z;float kd=floor(n.w*127.+.5);bool moves=kd>15.5;mat2 r1=mat2(b.z,b.w,-b.w,b.z),r2=mat2(b.x,b.y,-b.y,b.x);if(moves){q.xy=r1*(q.xy-PV.xy)+PV.xy;q.z-=c.w;}`;
/** In the wind: plants, and the cloth of a flag (WD 1) */
const SWAY = `vec2 sway(vec3 l,float high){float g=.6+.4*sin(T*.65+l.x*5.+l.y*4.);return vec2(sin(T*1.3+l.x*61.+l.y*37.),.45*sin(T*1.7+l.y*71.))*high*high*.030*g;}
vec3 wind(vec3 q,vec3 l,float kd){if(kd>10.5)q.xy+=sway(l,q.z);else if(WD>.5&&kd>3.5&&kd<4.5){float x=max(0.,q.x-.05);q.y+=sin(T*6.5-q.x*5.5+l.x*90.)*.13*x+.05*sin(T*11.-q.x*9.+q.z*3.)*x;q.z-=.10*x*x*(1.+.3*sin(T*2.1+l.y*50.));}return q;}`;
export const UNIT_VERTEX = `${HOLO_VERTEX}
${CORNER}${PIECE}layout(location=7)in vec4 s;layout(location=8)in vec4 o;uniform vec4 PV;
out vec3 w,E,lp;out vec2 uv;out float up;flat out float kind,chance,face;flat out mat3 M;flat out vec4 ST,TC;
void main(){${TURNED}M=mat3(1.);kind=moves?kd-16.:kd;if(moves)M=mat3(vec3(r1[0],0.),vec3(r1[1],0.),vec3(0.,0.,1.));
  up=q.z;q.z-=q.x*c.y;M=mat3(1.,0.,-c.y, 0.,1.,0., c.y,0.,1.)*M;q.y*=c.x;q.xy=r2*q.xy;M=mat3(vec3(r2[0],0.),vec3(r2[1],0.),vec3(0.,0.,1.))*M;
  lp=a.xyz+q*a.w;w=world(lp);E=e.xyz*PV.z;uv=t;chance=fract(e.w+c.z);face=p.w*PV.z;ST=s;TC=o;gl_Position=place(w);}`;
export const THING_VERTEX = `${HOLO_VERTEX}
${CORNER}layout(location=4)in vec4 a;layout(location=5)in vec4 b;uniform vec4 PV;uniform float WD;${GROUND}${SWAY}
out vec3 w,E,lp;out vec2 uv;out float up;flat out float kind,chance,face;flat out mat3 M;flat out vec4 ST,TC;
void main(){vec3 q=p.xyz*PV.z;kind=mod(floor(n.w*127.+.5),16.);up=q.z;q=wind(q,a.xyz,kind);q.x+=q.z*b.w;mat2 r=mat2(b.x,b.y,-b.y,b.x);M=mat3(vec3(r[0],0.),vec3(r[1],0.),vec3(0.,0.,1.));
  q.xy=r*q.xy;lp=a.xyz+q*a.w;w=world(lp);E=e.xyz*PV.z;uv=t;chance=b.z;face=p.w*PV.z;ST=vec4(ground(a.xy).rg,0.,0.);TC=vec4(0.,0.,0.,2.);gl_Position=place(w);}`;

export const UNIT_FRAGMENT = `${HOLO_FRAGMENT}
${LIT}in vec3 w,E,lp;in vec2 uv;in float up;flat in float kind,chance,face;flat in mat3 M;flat in vec4 ST,TC;
uniform highp sampler2DArray SKC,SKN;uniform float LY,TOP;
uniform vec3 TN;  // what this land does to the colours of stone and paint
uniform vec2 AG;  // how old the fortress is, and how much snow lies here
//                     hull dark glow window team metal stone roof earth wood rust plant
const float ROUGH[12]=float[12](.50,.82,.5,.16,.42,.34,.88,.50,.94,.84,.74,.72);
const float METAL[12]=float[12](.22,.0,.0,.0,.12,.85,.0,.45,.0,.0,.30,.0);
const vec3 ENEMY=vec3(1.,.050,.022);
void main(){float k=cut(w);int id=int(kind+.5);bool thing=TC.w>1.5,tank=TC.w>.5&&!thing;
  vec3 a=texture(SKC,vec3(uv,LY)).rgb,n=normalize(M*(texture(SKN,vec3(uv,LY)).rgb*2.-1.)),v=normalize(toLand(EYE-w)),flat3=normalize(cross(dFdx(lp),dFdy(lp)));
  if(dot(flat3,v)<0.)flat3=-flat3;if(id==11&&dot(n,v)<0.)n=-n;if(dot(n,v)<.02)n=normalize(mix(n,flat3,.6));
  float front=tank?0.:thing?smoothstep(.15,.5,ST.x):step(up,ST.x*TOP*1.04),lost=thing?min(1.,ST.y):ST.y,wreck=max(lost,ST.w),ro=ROUGH[id],me=METAL[id];
  vec3 col=tank?TC.rgb:mix(mix(ENEMY,MINT,front),PINK,lost);
  // the owner's paint; what is worn off or dirty in the picture stays so
  if(id==4){vec3 q=mix(col,vec3(dot(col,vec3(.33))),.12);a*=q*1.25;}
  if(!tank&&id!=4&&id!=11&&id!=2&&id!=3)a*=TN;
  if(thing)a*=.78+.44*chance;if(id==11){a*=mix(vec3(.80,.92,.80),vec3(1.35,1.15,.85),fract(chance*7.3));a*=.55+.6*smoothstep(0.,.8,up);}
  if(!tank){// years: splashed earth at the foot, streaks below every edge, and no two parts quite alike
    vec2 q=vec2(lp.x+lp.y,lp.z)/${UNIT.toFixed(4)};float s1=rough(vec2(q.x*2.6,q.y*.35)+chance*40.).x,s2=rough(q*1.1+chance*17.).x,foot=smoothstep(1.5,.05,up+s2*.9),streak=smoothstep(.5,.1,abs(n.z))*smoothstep(-.12,.35,s1)*smoothstep(.1,1.6,up);
    a*=1.+(chance-.5)*.16;a=mix(a,a*vec3(.56,.47,.38)+vec3(.012,.009,.006),clamp((.35+.65*AG.x)*(foot*.62+streak*.34),0.,.8)*(id==11||id==2?0.:1.));
    float cap=AG.y*smoothstep(.50,.80,n.z+s2*.25)*(id==2||id==3?0.:1.)*(id==11?.75:1.)*(1.-wreck);a=mix(a,vec3(.60,.645,.71),cap);ro=mix(ro,.7,cap);me*=1.-cap;}
  a=mix(a,vec3(.022,.019,.017)+a*.16,wreck*.88);ro=mix(ro,.9,wreck*.7);
  float shade=lit(lp+KL*.0008+flat3*.0010,.0009)*cloud(lp.xy)*smoothstep(-.06,.10,dot(flat3,KL)+(id==11?.5:0.)),low=mix(.48,1.,smoothstep(0.,thing?.18:.7,up));
  vec3 c=light(lp,n,v,a,ro,me,shade,low,id==11?1.:0.);
  // lamps, hot vents and crystals; lit windows
  if(id==2){float q=max(0.,dot(n,v));if(thing&&LY>6.5){vec3 cr=mix(vec3(1.,.42,.10),vec3(1.),.10);c=cr*(.10+.55*pow(1.-q,2.)+.55*smoothstep(.1,1.1,up)*(.75+.25*sin(T*1.1+chance*30.)))+c*.5+SUN*shade*pow(max(0.,dot(reflect(-v,n),KL)),40.)*.8;}
    else c=mix(mix(vec3(1.,.50,.14),vec3(.55,1.,.80),front*.5),col,tank?.25:0.)*(2.3+.5*sin(T*2.+chance*40.))*(1.-.9*wreck);}
  if(id==3){float on=step(.20,chance)*(.8+.2*step(.02,fract(chance*57.+T*.05)));on*=1.-wreck;c=c*.8+mix(vec3(1.,.62,.26),vec3(1.,.82,.52),fract(chance*9.))*on*(tank?.5:1.);}
  // on the table the hologram shows through: a thin light on the outline of machines and of whatever is taken
  float fr=pow(1.-max(0.,dot(flat3,v)),3.);vec3 f=max(fwidth(E),1e-6),d=E/f;float wide=max(f.x,max(f.y,f.z)),ln=smoothstep(1.45,.35,min(d.x,min(d.y,d.z)))*smoothstep(1.,4.5,face/max(wide,1e-5));
  if(!thing)c+=col*(fr*(tank?.28:.04+.16*front)+ln*(tank?.045:.03*front))*(1.-.7*OUT);
  c+=mix(vec3(1.,.90,.76),col,.3)*ST.z*(.02+.10*ln+.22*fr);
  if(TC.w<.5&&ST.x>.01&&ST.x<.99)c+=vec3(.7,1.,.85)*1.6*smoothstep(.07,.0,abs(up-ST.x*TOP*1.04));
  c=air(c,w,lp,shade);c*=1.-.72*smoothstep(.80,1.03,oval(w));c+=AMBER*born(w)*.8;O=safe(vec4(c*k,k));}`;

export const UNIT_SHADOW_VERTEX = `#version 300 es
precision highp float;${LIGHT}
layout(location=0)in vec4 p;layout(location=2)in vec4 n;${PIECE}uniform vec4 PV;
void main(){${TURNED}q.z-=q.x*c.y;q.y*=c.x;q.xy=r2*q.xy;gl_Position=vec4(fromLight(a.xyz+q*a.w),1.);}`;
export const THING_SHADOW_VERTEX = `#version 300 es
precision highp float;${LIGHT}uniform float T,WD;${SWAY}
layout(location=0)in vec4 p;layout(location=2)in vec4 n;layout(location=4)in vec4 a;layout(location=5)in vec4 b;uniform vec4 PV;
void main(){vec3 q=wind(p.xyz*PV.z,a.xyz,mod(floor(n.w*127.+.5),16.));q.x+=q.z*b.w;q.xy=mat2(b.x,b.y,-b.y,b.x)*q.xy;gl_Position=vec4(fromLight(a.xyz+q*a.w),1.);}`;
