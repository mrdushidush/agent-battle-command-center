/**
 * The shaders for everything solid on the land: the ground, the machines and bases, and what
 * grows and lies around. One light for all of them: a key lamp with shadows, the soft light of the
 * room, and up to LIGHTS small lamps that come and go with flashes, fires and explosions.
 */
import { DEPTH, LAND_EDGE } from './land';
import { GROUND, HOLO_FRAGMENT, HOLO_VERTEX, LIGHT } from './shaders';

export const LIGHTS = 12;
/** The kinds of ground, in the order of room/ground-N-*.avif */
export const GROUNDS = ['soil', 'grass', 'rock', 'road', 'concrete', 'ash'] as const;
const LAND_SIZE = `vec2(${(2 * LAND_EDGE).toFixed(3)},${(2 * DEPTH * LAND_EDGE).toFixed(4)})`;

export const LIT = `${LIGHT}uniform highp sampler2DShadow SDW;uniform vec2 RO;uniform vec4 PL[${LIGHTS}];uniform vec3 PC[${LIGHTS}];uniform int PN;
vec3 toLand(vec3 q){return vec3(RO.x*q.x+RO.y*q.y,-RO.y*q.x+RO.x*q.y,q.z);}
// noise and its slope
vec3 rough(vec2 p){vec2 i=floor(p),f=p-i,u=f*f*f*(f*(f*6.-15.)+10.),du=30.*f*f*(f*(f-2.)+1.);float a=hash(i),b=hash(i+vec2(1.,0.)),c=hash(i+vec2(0.,1.)),d=hash(i+vec2(1.,1.)),e=a-b-c+d;return vec3(a+(b-a)*u.x+(c-a)*u.y+e*u.x*u.y-.5,du*(vec2(b-a,c-a)+e*u.yx));}
// thin clouds pass between the lamp and the land
float cloud(vec2 p){p+=vec2(T*.0045,T*.0021);float n=rough(p*3.1).x+.5*rough(p*6.7+3.).x+.25*rough(p*14.+9.).x;return 1.-.34*smoothstep(.02,.46,n);}
// how much of the lamp gets here, 0 to 1
float lit(vec3 l,float soft){vec3 q=fromLight(l)*.5+.5;if(any(lessThan(q.xy,vec2(.004)))||any(greaterThan(q.xy,vec2(.996))))return 1.;vec2 d=soft*.5/LB.zw;float s=0.;for(int y=0;y<4;y++)for(int x=0;x<4;x++)s+=texture(SDW,vec3(q.xy+(vec2(x,y)-1.5)*.667*d,q.z));return s/16.;}
const vec3 LAMP=vec3(1.,.84,.62)*4.9;
// the room as a surface sees it: dark floor, cool air above, a row of lamps
vec3 room(vec3 d,float ro){float s=mix(.10,.9,ro);return mix(vec3(.050,.040,.032),vec3(.092,.122,.172),smoothstep(-.35-s*.3,.45+s*.3,d.z))+vec3(1.,.90,.74)*.9*(1.-.75*ro)*smoothstep(.16+s*.5,.0,abs(d.z-.42))*smoothstep(-.9,.6,-d.x);}
// what a surface scatters and mirrors of one light
vec3 from(vec3 n,vec3 v,vec3 L,vec3 a,vec3 f0,float ro){float nl=dot(n,L);if(nl<=0.)return vec3(0.);vec3 h=normalize(L+v);float nh=max(dot(n,h),0.),nv=max(dot(n,v),.03),q=ro*ro,k=(ro+1.)*(ro+1.)*.125,d=nh*nh*(q*q-1.)+1.;vec3 F=f0+(1.-f0)*pow(1.-max(dot(v,h),0.),5.);
  return (a*(1.-F)+F*min(q*q/(d*d)*.25/((nl*(1.-k)+k)*(nv*(1.-k)+k)),24.))*nl;}
// the look of the land: shade deeper and cooler, light a little warmer. The room around the table doesn't get it
vec3 grade(vec3 c){float y=dot(c,vec3(.2126,.7152,.0722));c=max(mix(vec3(y),c,1.12),0.);return c*mix(vec3(.60,.64,.72),vec3(1.10,1.06,1.),smoothstep(.0,.34,y));}
// the air between the eye and the far side of the table
vec3 air(vec3 c,vec3 w,float sh){return mix(c,vec3(.150,.140,.128)*(.62+.38*sh),.20*smoothstep(5.05,7.40,length(EYE-w)));}
// everything together. a: colour, ro: how rough, me: how much metal, sh: the lamp here, ao: how open it lies, thin: light comes through it
vec3 light(vec3 l,vec3 n,vec3 v,vec3 a,float ro,float me,float sh,float ao,float thin){vec3 f0=mix(vec3(.04),a,me),c=a*(1.-me),o=c*room(n,1.)*ao;float nv=max(dot(n,v),0.);
  vec3 F=f0+(max(vec3(1.-ro),f0)-f0)*pow(1.-nv,5.);o+=F*room(reflect(-v,n),ro)*ao;o+=LAMP*sh*(from(n,v,KL,c,f0,ro)+c*thin*(.35+.35*max(0.,dot(n,-KL))));
  for(int i=0;i<PN;i++){vec3 d=PL[i].xyz-l;float q=dot(d,d)/(PL[i].w*PL[i].w);if(q<1.){float f=(1.-q*q)*(1.-q*q)/(1.+24.*q);o+=PC[i]*f*mix(.4,1.,ao)*(from(n,v,normalize(d),c,f0,max(ro,.3))+c*.10);}}
  return grade(o);}
`;

export const LAND_VERTEX = `${HOLO_VERTEX}
layout(location=0)in vec3 p;layout(location=1)in vec3 n;layout(location=2)in vec2 r;layout(location=3)in vec3 b;
out vec3 l,w,N;out vec2 rd,bake;out float nd;
void main(){l=p;w=world(p);N=n;rd=r;nd=b.z;bake=b.xy;gl_Position=place(w);}`;

export const LAND_FRAGMENT = `${HOLO_FRAGMENT}
${LIT}in vec3 l,w,N;in vec2 rd,bake;in float nd;uniform float SW;uniform sampler2D TRK;uniform highp sampler2DArray GC,GN;${GROUND}
float line(float x,float f){return 1.-smoothstep(.42,1.15,abs(fract(x-.5)-.5)/max(f,1e-4));}
vec3 sumC=vec3(0.),sumN=vec3(0.);float sumK=0.;
// one kind of ground. Two looks at the same tile, turned and in another size, so that nobody sees it repeat
void lay(float k,float id,vec2 u,float m,float size){if(k<.01)return;u*=size;vec2 dx=dFdx(u),dy=dFdy(u);const mat2 R=mat2(.8,.6,-.6,.8);vec2 q=R*u*.57+.37;
  vec3 a=textureGrad(GC,vec3(u,id),dx,dy).rgb,b=textureGrad(GN,vec3(u,id),dx,dy).rgb,c=textureGrad(GC,vec3(q,id),R*dx*.57,R*dy*.57).rgb,d=textureGrad(GN,vec3(q,id),R*dx*.57,R*dy*.57).rgb;
  float e=smoothstep(-.10,.10,m+(d.b-b.b)*.5);vec3 g=mix(b,vec3((d.rg*2.-1.)*R*.5+.5,d.b),e);k*=.22+g.b;k*=k*k;sumC+=k*mix(a,c,e);sumN+=k*vec3(g.rg*2.-1.,g.b);sumK+=k;}
void main(){float k=cut(w),px=max(length(dFdx(l.xy)),length(dFdy(l.xy)));vec4 own=ground(l.xy);vec3 tq=clamp(own.rgb,0.,2.);float foot=clamp(own.a,0.,1.),nr=clamp(nd,0.,1.);
  vec3 n=normalize(N),v=normalize(toLand(EYE-w));vec2 trk=texture(TRK,l.xy/${LAND_SIZE}+.5).rg;
  float sea=1.-smoothstep(-.0035,.0015,l.z),river=(1.-sea)*smoothstep(.0072,.0038,l.z),wet=max(sea,river),shore=smoothstep(.0135,.0060,l.z);
  float d=abs(rd.x),m0=rough(l.xy*9.).x+.5*rough(l.xy*23.+5.).x,m1=rough(l.xy*41.).x+.5*rough(l.xy*97.).x,steep=1.-n.z;
  float dry=smoothstep(-.08,.42,rough(l.xy*2.4+2.7).x),damp=smoothstep(.02,.40,rough(l.xy*3.6+11.).x);
  // which ground lies here
  float way=smoothstep(.0178,.0150,d+m1*.0022),yard=smoothstep(.066,.050,nr+m1*.010)*foot,cliff=smoothstep(.030,.105,steep+m1*.028)+smoothstep(.040,.060,l.z+m0*.01)*.5,lawn=smoothstep(-.12,.20,m0+.10+damp*.16-dry*.08)*(1.-cliff)*(1.-smoothstep(.095,.050,nr))*(1.-shore),burnt=clamp(trk.g*1.5+tq.y*smoothstep(.085,.040,nr+m1*.02)*.85,0.,1.);
  float rest=(1.-way)*(1.-.92*yard);vec2 u=l.xy*15.2;
  lay(max(.02,rest*(1.-min(1.,cliff))*(1.-.85*lawn))*(1.-.8*burnt),0.,u,m1,1.);lay(rest*lawn*(1.-burnt),1.,u,m1,1.1);float wall=rest*min(1.,cliff)*(1.-.5*burnt),over=smoothstep(.45,.80,n.z),side=smoothstep(-.25,.25,abs(n.x)-abs(n.y));
  // rock from above, and on steep walls from the side, or it would be drawn out into stripes
  lay(wall*over,2.,u,m1,.72);lay(wall*(1.-over)*side,2.,l.yz*15.2,m1,.72);lay(wall*(1.-over)*(1.-side),2.,l.xz*15.2,m1,.72);
  float s=rd.y;lay(way*(1.-.6*burnt),3.,vec2(rd.x,s)*15.2,-1.,1.3);lay(yard*(1.-way)*(1.-.6*burnt)*smoothstep(-.35,.15,m1+.18),4.,u.yx,-1.,1.25);lay(burnt,5.,u,m1,1.2);
  vec3 a=sumC/sumK,g=sumN/sumK;float h=g.z;
  // large patches, or the land looks like one carpet
  a*=mix(vec3(1.),vec3(.70,.80,.78),lawn*rest);a*=.70+.60*clamp(m0+.5,0.,1.);a=mix(a,a*vec3(1.14,.99,.80),dry);a=mix(a,a*vec3(.66,.74,.62),damp*(1.-way)*(1.-yard)*(1.-shore));a*=mix(.78,1.05,smoothstep(-.004,.028,l.z));a=mix(a,vec3(.34,.28,.19)*(.7+.6*h),shore*(1.-wet)*.7);
  // ruts of the machines, paint on the road
  float rut=trk.r*(1.-wet);a*=1.-.48*rut;vec2 tilt=g.xy*(1.-.5*rut);float worn=smoothstep(-.25,.20,m1)*way*smoothstep(.012,.005,px*6.);
  a=mix(a,vec3(.52,.48,.40),worn*.62*max(smoothstep(.0007,.0003,abs(d-.0136)),smoothstep(.00085,.0004,d)*step(.45,fract(s*27.))));
  n=normalize(vec3(n.xy/max(n.z,.2)+tilt*mix(1.15,.8,way),1.));float shade=lit(l+vec3(0.,0.,.0008)+n*.0004,.0016)*cloud(l.xy),occ=mix(.55,1.,clamp(bake.x,0.,1.))*mix(.68,1.,smoothstep(.05,.45,h));
  float ro=mix(.94,.78,way);ro=mix(ro,.35,shore*(1.-wet)*.6);vec3 c=light(l,n,v,a,ro,0.,shade,occ,0.);c+=a*LAMP*.075*occ*steep; // walls get light back from the ground across
  // water: waves that run against each other, the lamp and the room in them, sand that shines through, foam at the shore
  if(wet>.004){vec2 q=l.xy*vec2(1.,1.25);vec3 w1=rough(q*78.+vec2(T*.34,T*.13)),w2=rough(q.yx*124.-vec2(T*.27,T*.39)),w3=rough(q*310.+vec2(-T*.6,T*.5));float near=smoothstep(.010,.002,px);vec2 sl=(w1.yz*.042+w2.zy*.034)*mix(.58,1.,near)+w3.yz*.016*near;vec3 m=normalize(vec3(-sl*mix(.55,1.,sea),1.));
    float deep=sea*smoothstep(.001,-.0065,l.z)+river*.42*smoothstep(.0055,.0022,l.z),fr=.03+.97*pow(1.-max(dot(m,v),0.),5.);vec3 body=mix(a*.45*vec3(.48,.80,.75),vec3(.006,.036,.050),clamp(deep*1.45+.16,0.,1.));
    vec3 r=reflect(-v,m);vec3 y=body*(.28+1.05*shade)*(.9+.4*w1.x)+room(r,.08)*fr*2.7+LAMP*shade*pow(max(dot(r,KL),0.),110.)*3.6;
    float edge=sea*smoothstep(-.0042,-.0004,l.z+w1.x*.0016+.0011*sin(T*.8+l.x*40.))*(1.-smoothstep(-.0002,.0016,l.z)),foam=edge*smoothstep(-.10,.28,w2.x+w3.x*.8+edge*.42);y+=vec3(.75,.80,.80)*foam*(.12+.50*shade);
    for(int i=0;i<PN;i++){vec3 e=PL[i].xyz-l;float f=max(0.,1.-dot(e,e)/(PL[i].w*PL[i].w));y+=PC[i]*f*f*(.02+.5*pow(max(dot(r,normalize(e)),0.),40.));}c=mix(c,y,smoothstep(0.,.35,wet));}
  // what the table itself draws on the land: whose it is, the heights near the rim, the wave of a fall
  vec3 col=mix(mix(AMBER,MINT,min(1.,tq.x)),PINK,min(1.,tq.y));float z=l.z/.0055,fz=fwidth(z),c1=line(z,fz)*smoothstep(.9,.35,fz),z4=z*.25,c5=line(z4,fwidth(z4))*smoothstep(.85,.3,fwidth(z4)),out1=smoothstep(.80,1.03,oval(w));
  float ring=1.-smoothstep(0.,fwidth(nd)*1.4+.0004,abs(nd-.064));c*=1.-.72*out1;c+=col*(c1*.35+c5*.8)*(.010+.34*out1)*(1.-sea*.7)+col*ring*(.10+.75*foot)*(1.-way)*(1.-wet);
  c+=a*col*foot*smoothstep(.085,.05,nr)*.34;
  float stud=smoothstep(.0011,.0004,length(vec2(abs(d-.0158),(fract(s*34.)-.5)/34.)))*(.35+.65*step(.55,fract(s*34./9.-T*.55))),dimmed=smoothstep(.0035,.0012,px);
  vec3 guide=mix(vec3(1.,.55,.16),MINT,min(1.,tq.x));c+=(1.-wet*.6)*guide*(stud*2.6*dimmed+(1.-dimmed)*.34*exp(-d*d/.00006));
  float sw=fract(rd.y*.22-SW/6.2831853);c+=col*pow(sw,14.)*smoothstep(1.,.97,sw)*(.02+.10*c1);c+=vec3(1.,.85,.6)*tq.z*.03*(1.-wet)+col*wave(l.xy)*(.30+.7*c1);
  float hd=length(l.xy-HV.xy),fd=fwidth(hd);c+=vec3(1.,.9,.6)*HV.w*(smoothstep(.003+fd,.0,abs(hd-HV.z))*1.2+.05*step(hd,HV.z));
  c=air(c,w,shade);c+=AMBER*rim(w)*.48;O=safe(vec4(c*k,k*.97));}`;

/** The corner of a model, turned and placed. For one machine or base (uniforms), or for many things at once (attributes) */
const CORNER = `layout(location=0)in vec4 p;layout(location=1)in vec2 t;layout(location=2)in vec4 n;layout(location=3)in vec4 e;`;
const SWAY = `vec2 sway(vec3 l,float high){return vec2(sin(T*1.3+l.x*61.+l.y*37.),.45*sin(T*1.7+l.y*71.))*high*high*.028;}`;
export const UNIT_VERTEX = `${HOLO_VERTEX}
${CORNER}
uniform vec4 AT;  // place on the land, size
uniform vec4 TU;  // turn of the whole (cos, sin), turn of the moving part (cos, sin)
uniform vec4 PV;  // the line the moving part turns around, size of the numbers, nose down
out vec3 w,E,lp;out vec2 uv;out float up;flat out float kind,chance,face;flat out mat3 M;flat out vec3 own;
void main(){vec3 q=p.xyz*PV.z;kind=floor(n.w*127.+.5);M=mat3(1.);
  if(kind>15.5){kind-=16.;mat2 r=mat2(TU.z,TU.w,-TU.w,TU.z);q.xy=r*(q.xy-PV.xy)+PV.xy;M=mat3(vec3(r[0],0.),vec3(r[1],0.),vec3(0.,0.,1.));}
  up=q.z;q.z-=q.x*PV.w;M=mat3(1.,0.,-PV.w, 0.,1.,0., PV.w,0.,1.)*M;mat2 r=mat2(TU.x,TU.y,-TU.y,TU.x);q.xy=r*q.xy;M=mat3(vec3(r[0],0.),vec3(r[1],0.),vec3(0.,0.,1.))*M;
  lp=AT.xyz+q*AT.w;w=world(lp);E=e.xyz*PV.z;uv=t;chance=e.w;face=p.w*PV.z;own=vec3(0.);gl_Position=place(w);}`;
export const THING_VERTEX = `${HOLO_VERTEX}
${CORNER}layout(location=4)in vec4 a;layout(location=5)in vec4 b;uniform vec4 PV;${GROUND}${SWAY}
out vec3 w,E,lp;out vec2 uv;out float up;flat out float kind,chance,face;flat out mat3 M;flat out vec3 own;
void main(){vec3 q=p.xyz*PV.z;kind=floor(n.w*127.+.5);if(kind>15.5)kind-=16.;up=q.z;if(kind>10.5)q.xy+=sway(a.xyz,q.z);q.x+=q.z*b.w;mat2 r=mat2(b.x,b.y,-b.y,b.x);M=mat3(vec3(r[0],0.),vec3(r[1],0.),vec3(0.,0.,1.));
  q.xy=r*q.xy;lp=a.xyz+q*a.w;w=world(lp);E=e.xyz*PV.z;uv=t;chance=b.z;face=p.w*PV.z;own=ground(a.xy).rgb;gl_Position=place(w);}`;

export const UNIT_FRAGMENT = `${HOLO_FRAGMENT}
${LIT}in vec3 w,E,lp;in vec2 uv;in float up;flat in float kind,chance,face;flat in mat3 M;flat in vec3 own;
uniform highp sampler2DArray SKC,SKN;uniform float LY;
uniform vec4 ST;  // taken, lost, hit, how much of it stands
uniform vec4 TC;  // colour of a squad; 0 = a base, 1 = a machine, 2 = a thing that lies around
uniform float TOP;// height of the model
//                     hull dark glow window team metal stone roof earth wood rust plant
const float ROUGH[12]=float[12](.50,.82,.5,.16,.42,.34,.88,.50,.94,.84,.74,.72);
const float METAL[12]=float[12](.22,.0,.0,.0,.12,.85,.0,.45,.0,.0,.30,.0);
void main(){float k=cut(w);int id=int(kind+.5);bool thing=TC.w>1.5,tank=TC.w>.5&&!thing;float stands=ST.w*TOP*1.03;if(TC.w<.5&&ST.w<1.&&up>stands)discard;
  vec3 a=texture(SKC,vec3(uv,LY)).rgb,n=normalize(M*(texture(SKN,vec3(uv,LY)).rgb*2.-1.)),v=normalize(toLand(EYE-w)),flat3=normalize(cross(dFdx(lp),dFdy(lp)));
  if(dot(flat3,v)<0.)flat3=-flat3;if(id==11&&dot(n,v)<0.)n=-n;if(dot(n,v)<.02)n=normalize(mix(n,flat3,.6));
  float front=TC.w>.5?0.:step(up,ST.x*TOP*1.04),lost=thing?0.:ST.y,ro=ROUGH[id],me=METAL[id];
  vec3 col=thing?mix(mix(AMBER,MINT,min(1.,own.x)),PINK,min(1.,own.y)):tank?TC.rgb:mix(mix(vec3(1.,.47,.10),MINT,front),PINK,lost);
  // the owner's paint; what is worn off or dirty in the picture stays so
  if(id==4){vec3 q=mix(col,vec3(dot(col,vec3(.33))),.12);a*=q*1.25;}
  if(thing)a*=.78+.44*chance;if(id==11){a*=mix(vec3(.80,.92,.80),vec3(1.35,1.15,.85),fract(chance*7.3));a*=.55+.6*smoothstep(0.,.8,up);}
  a=mix(a,vec3(.022,.019,.017)+a*.16,lost*.86);ro=mix(ro,.9,lost*.7);
  float shade=lit(lp+KL*.0008+flat3*.0010,.0009)*cloud(lp.xy)*smoothstep(-.06,.10,dot(flat3,KL)+(id==11?.5:0.)),low=mix(.48,1.,smoothstep(0.,.18,up));
  vec3 c=light(lp,n,v,a,ro,me,shade,low,id==11?1.:0.);
  // lamps, hot vents and crystals; lit windows
  if(id==2){float q=max(0.,dot(n,v));if(thing){vec3 in1=mix(col,vec3(1.),.18);c=in1*(.10+.55*pow(1.-q,2.)+.55*smoothstep(.1,1.1,up)*(.75+.25*sin(T*1.1+chance*30.)))+c*.5+LAMP*shade*pow(max(0.,dot(reflect(-v,n),KL)),40.)*.8;}
    else c=mix(mix(vec3(1.,.50,.14),vec3(.55,1.,.80),front*.5),col,tank?.25:0.)*(2.3+.5*sin(T*2.+chance*40.))*(1.-.9*lost);}
  if(id==3){float on=step(.20,chance)*(.8+.2*step(.02,fract(chance*57.+T*.05)));on*=1.-lost;c=c*.8+mix(vec3(1.,.62,.26),vec3(1.,.82,.52),fract(chance*9.))*on*(tank?.5:1.35);}
  // the hologram shows through: a thin light on the outline, and lines while a base is being built up
  float fr=pow(1.-max(0.,dot(flat3,v)),3.);vec3 f=max(fwidth(E),1e-6),d=E/f;float wide=max(f.x,max(f.y,f.z)),ln=smoothstep(1.45,.35,min(d.x,min(d.y,d.z)))*smoothstep(1.,4.5,face/max(wide,1e-5));
  if(!thing)c+=col*(fr*(tank?.28:.10)+ln*(tank?.045:.025));
  c+=mix(vec3(1.,.90,.76),col,.3)*ST.z*(thing?0.:1.)*(.02+.10*ln+.22*fr);
  if(TC.w<.5&&ST.w<1.){float q=smoothstep(.45,.0,stands-up);c=mix(c,col*(.10+ln*1.5),q)+col*2.4*smoothstep(.05,.0,stands-up);}
  if(TC.w<.5&&ST.x>.01&&ST.x<.99)c+=vec3(.7,1.,.85)*1.6*smoothstep(.07,.0,abs(up-ST.x*TOP*1.04));
  c=air(c,w,shade);c*=1.-.72*smoothstep(.80,1.03,oval(w));O=safe(vec4(c*k,k));}`;

export const UNIT_SHADOW_VERTEX = `#version 300 es
precision highp float;${LIGHT}
layout(location=0)in vec4 p;layout(location=2)in vec4 n;uniform vec4 AT,TU,PV;uniform float UP;
void main(){vec3 q=p.xyz*PV.z;if(floor(n.w*127.+.5)>15.5)q.xy=mat2(TU.z,TU.w,-TU.w,TU.z)*(q.xy-PV.xy)+PV.xy;
  q.z=min(q.z,UP)-q.x*PV.w;q.xy=mat2(TU.x,TU.y,-TU.y,TU.x)*q.xy;gl_Position=vec4(fromLight(AT.xyz+q*AT.w),1.);}`;
export const THING_SHADOW_VERTEX = `#version 300 es
precision highp float;${LIGHT}uniform float T;${SWAY}
layout(location=0)in vec4 p;layout(location=2)in vec4 n;layout(location=4)in vec4 a;layout(location=5)in vec4 b;uniform vec4 PV;
void main(){vec3 q=p.xyz*PV.z;if(mod(floor(n.w*127.+.5),16.)>10.5)q.xy+=sway(a.xyz,q.z);q.x+=q.z*b.w;q.xy=mat2(b.x,b.y,-b.y,b.x)*q.xy;gl_Position=vec4(fromLight(a.xyz+q*a.w),1.);}`;
