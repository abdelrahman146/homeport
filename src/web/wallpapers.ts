import type { Mood } from './scene.ts';

/**
 * The backgrounds. Each is a small program for the graphics card: `scene` gives the colour of one point, so the glass on top can ask for the
 * point it bends to. The colours of the hour come from scene.ts, so every background goes through the day.
 *
 * `u` is the point with the height of the screen as 1 and x counted from the middle, `soft` how blurred it should be.
 */
export const COMMON = /* glsl */ `
precision highp float;
uniform vec2 R, CAM, SUN, MOON; uniform float D, T, SOFT, STARS, NIGHT; uniform vec3 TOP, MID, LOW, FAR, NEAR;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise(p);p=mat2(1.6,1.2,-1.2,1.6)*p+7.3;a*=.5;}return v;}
vec3 sky(vec2 u){return u.y<.34?mix(TOP,MID,smoothstep(0.,.34,u.y)):mix(MID,LOW,smoothstep(.32,.60,u.y));}
float far(vec2 u,vec2 at){return length(u-vec2((at.x-R.x*.5)/R.y,at.y/R.y));}
vec3 shine(vec2 u){float s=far(u,SUN),m=far(u,MOON);
  return vec3(1.,.82,.6)*(.12*exp(-s*6.5)+.46*exp(-s*17.))*(1.-NIGHT*.7)*(1.-min(SOFT*18.,.9))+vec3(.95,.8,.85)*.30*exp(-m*9.)*STARS;}
float stars(vec2 u,float soft){if(STARS<.02||soft>.02)return 0.;vec2 g=(u+CAM*.004)*46.,id=floor(g);float h=hash(id);if(h<.9)return 0.;
  vec2 o=vec2(hash(id+3.1),hash(id+7.7))*.8+.1;return STARS*smoothstep(.055*(h-.86)*9.,0.,length(fract(g)-o))*(.55+.45*sin(T*(.5+h)+h*40.));}
`;

const DUNES = /* glsl */ `
float crest(float i,float x){float s=mod(i,2.)<.5?1.:-1.;return .47+i*.105+s*x*(.10-.012*i)+.085*sin(x*(1.55+.22*i)+i*2.4+T*.045*s)+.028*sin(x*(3.7-.3*i)-i*1.1-T*.06);}
vec3 scene(vec2 u,float soft){
  vec3 c=sky(u)+stars(u,soft)*vec3(1.,.93,.86)+shine(u);float s=far(u,SUN);
  for(int k=0;k<5;k++){float i=float(k),f=i/4.,z=.10+.9*f,x=u.x+CAM.x*.045*z,d=u.y-crest(i,x)-CAM.y*.018*z,e=soft*(1.+f)+.0011;
    if(k>0)c*=mix(vec3(1.),NEAR*.8+.22,.55*exp(min(d,0.)*(10.+4.*f)));
    vec3 b=mix(FAR,NEAR,pow(f,.85));float turn=.5+.5*sin(x*(1.55+.22*i)+i*2.4+1.2);
    vec3 l=mix(mix(b,LOW,.46-.24*f)*(1.02+.2*turn),b*.78,smoothstep(0.,.30-.03*i,d));
    l+=LOW*.30*exp(-max(d,0.)*70./(1.+soft*60.))*(.35+.65*turn)*(1.-.45*f)+vec3(1.,.8,.62)*.16*exp(-s*4.)*(1.-f)*(1.-NIGHT);
    c=mix(c,l,smoothstep(-e,e,d));}
  return c;}`;

const AURORA = /* glsl */ `
vec3 light(vec2 u){
  vec3 c=vec3(0.);float power=.14+.64*max(STARS,NIGHT*.55);
  for(int k=0;k<3;k++){float i=float(k),x=u.x+CAM.x*.012*(i+1.);
    float fold=x*1.15+.55*noise(vec2(x*1.5+i*4.,T*.05+i))+i*.37;
    float foot=.40+.05*i+.10*sin(fold*2.3+i*1.9+T*.05)+.04*sin(fold*5.1-T*.07);
    float up=foot-u.y,rays=.45+.55*noise(vec2(fold*16.+T*.16,i*5.+u.y*.7)),
      body=smoothstep(-.012,.045,up)*exp(-max(up,0.)*(5.2-i*.8)),patchy=smoothstep(.12,.75,noise(vec2(x*1.1-T*.03+i*9.,i)));
    c+=mix(vec3(.16,.95,.62),mix(vec3(.16,.72,.95),vec3(.72,.30,.92),i*.5),smoothstep(0.,.26,up))*body*rays*patchy*power*(.80-.14*i);}
  return c;}
float peaks(float x,float i){return .60+i*.055-(.12-.03*i)*(1.-abs(2.*noise(vec2(x*(1.8+i)+i*7.,3.))-1.))-.022*noise(vec2(x*11.+i*3.,1.));}
vec3 air(vec2 u,float soft){return sky(u)*(1.-.22*NIGHT)+stars(u,soft)*vec3(.9,.97,1.)+shine(u)*.7+light(u);}
vec3 land(vec2 u,float soft,vec3 c){
  for(int k=0;k<2;k++){float i=float(k),d=u.y-peaks(u.x+CAM.x*(.012+.014*i),i),e=.0012+soft;
    vec3 b=mix(FAR,NEAR,.35+.5*i)*mix(vec3(1.),vec3(.8,1.02,1.1),NIGHT);c=mix(c,mix(b,mix(b,LOW,.4),smoothstep(0.,.2,d)*(1.-i*.6)),smoothstep(-e,e,d));}
  return c;}
vec3 scene(vec2 u,float soft){
  const float shore=.70;if(u.y<shore)return land(u,soft,air(u,soft));
  float d=u.y-shore;vec2 m=vec2(u.x,shore-d*1.18);
  float w=noise(vec2(u.x*7.,d*90./(1.+d*5.)-T*.5))-.5;m+=vec2(w*.045,w*.05)*smoothstep(0.,.1,d);
  vec3 c=land(m,soft+.007+.05*d,air(m,.03));return mix(c*(.80-.75*d),NEAR,.12+.9*d)+LOW*.18*exp(-d*170.);}`;

const OCEAN = /* glsl */ `
vec3 scene(vec2 u,float soft){
  float hor=.565+CAM.y*-.006;vec3 above=sky(vec2(u.x,u.y*1.03));
  if(u.y<hor){float band=fbm(vec2(u.x*1.6-T*.008+CAM.x*.02,u.y*9.));vec3 c=above+stars(u,soft)+shine(u)*1.1;
    return mix(c,mix(MID,LOW,.8)*1.06,smoothstep(.5,.85,band)*smoothstep(.20,.48,u.y)*.5);}
  float d=u.y-hor,z=.055/(d+.012),x=(u.x+CAM.x*.03)*z*9.,blur=1./(1.+soft*60.);
  float swell=sin(z*20.+T*.55+1.6*noise(vec2(x*.35,z*3.)))*.5+.5,chop=noise(vec2(x*2.2+T*.22,z*46.+T*.9)),fine=noise(vec2(x*6.-T*.3,z*110.+T*1.7));
  float wave=mix(.5,swell*.45+chop*.38+fine*.17,blur);
  vec3 deep=mix(mix(MID,NEAR,.45),NEAR,smoothstep(0.,.36,d)),c=mix(deep,mix(LOW,MID,.35),smoothstep(.40,.86,wave)*(.62-.75*d));
  c=mix(c,LOW,exp(-d*42.)*.6);
  float sx=u.x-(SUN.x-R.x*.5)/R.y,mx=u.x-(MOON.x-R.x*.5)/R.y,wide=.03+d*.42;
  float spark=smoothstep(.56,.80,chop*.6+fine*.4);spark=mix(.35,spark,blur);
  c+=vec3(1.,.80,.56)*exp(-sx*sx/(wide*wide))*(.12+spark*1.05*smoothstep(.34,.12,d))*(1.-NIGHT);
  c+=vec3(.92,.86,1.)*exp(-mx*mx/(wide*wide))*(.05+spark*.60*smoothstep(.34,.12,d))*STARS;
  return c;}`;

const CLOUDS = /* glsl */ `
vec3 scene(vec2 u,float soft){
  vec3 c=sky(u)+stars(u,soft)+shine(u)*1.15;float s=far(u,SUN),m=far(u,MOON);
  for(int k=0;k<4;k++){float i=float(k),f=i/3.,z=.2+.8*f;vec2 q=vec2(u.x+CAM.x*.05*z+T*(.0035+.006*f)+i*5.3,u.y-CAM.y*.016*z);
    float big=2.1-.45*f,puff=fbm(vec2(q.x*big,q.y*big*1.15+i*3.+T*.006)),top=.50+.125*i+.16*(.5-puff)*2.*(1.-.15*f)-.05*noise(vec2(q.x*1.1,i));
    float d=u.y-top,e=.012+.022*f+soft,a=smoothstep(-e,e*2.2,d);
    float relief=fbm(vec2(q.x*big*1.9+2.,q.y*big*2.6));
    vec3 lit=mix(LOW,vec3(1.,.96,.92),.32*(1.-NIGHT)),shade=mix(mix(FAR,MID,.45),NEAR,.12+.45*f);
    vec3 b=mix(lit,shade,clamp(smoothstep(-.02,.24,d)*.85+(relief-.45)*.9,0.,1.));
    b+=vec3(1.,.80,.60)*.30*exp(-s*4.5)*(1.-NIGHT)*(1.-f*.6)+vec3(.8,.75,1.)*.14*exp(-m*5.)*STARS;
    c=mix(c,b,a*(.86+.14*f));}
  return mix(c,NEAR,smoothstep(.72,1.08,u.y)*.62);}`;

const PINES = /* glsl */ `
float trees(float x,float size,float seed){float v=0.;
  for(int k=0;k<2;k++){float g=x/size+float(k)*.5+seed,id=floor(g),f=fract(g)-.5,h=.45+.55*hash(vec2(id,seed+float(k)*9.));
    float side=abs(f+(hash(vec2(id,seed+4.))-.5)*.25);float jag=.045*fract(side*13.);v=max(v,h*(1.-side*3.3)+jag*step(side,.27));}
  return max(v,0.)*size*2.3;}
vec3 scene(vec2 u,float soft){
  vec3 c=sky(u)+stars(u,soft)+shine(u);
  for(int k=0;k<5;k++){float i=float(k),f=i/4.,z=.1+.9*f,x=u.x+CAM.x*.05*z,size=.020+.034*f*f+.010*f;
    float hill=.555+.088*i+.045*sin(x*(1.7-.15*i)+i*2.2)+.020*sin(x*4.1+i*4.)-CAM.y*.014*z,d=u.y-(hill-trees(x,size,i*3.7+1.)*(1.-min(soft*12.,.7))),e=.0011+soft*(1.+f);
    float mist=fbm(vec2(x*1.7+T*(.012+.008*i)+i*4.,u.y*4.5-T*.006));
    vec3 b=mix(mix(FAR,MID,.25),NEAR*.82,pow(f,.8));b=mix(b,mix(LOW,MID,.35),smoothstep(.0,.13,u.y-hill)*(.30+.85*mist)*(1.-f)*.95+.10*(1.-f));
    c=mix(c,b,smoothstep(-e,e,d));}
  return c;}`;

const RAIN = /* glsl */ `
vec3 street(vec2 u,float soft){
  vec3 c=mix(mix(TOP,MID,u.y*1.5),mix(NEAR,MID,.35),smoothstep(.25,.95,u.y))*.92;
  for(int k=0;k<16;k++){float i=float(k),a=hash(vec2(i,2.)),b=hash(vec2(i,5.)),h=hash(vec2(i,8.)),r=.030+.050*b;
    vec2 at=vec2((a-.5)*2.3+CAM.x*.05*(b-.3),.50+.34*h*h+.05*sin(i));float d=length(u-at),e=.010+soft*1.5;
    float disc=smoothstep(r+e,r-e,d)*(.62+.5*smoothstep(r*.45,r,d));
    vec3 l=mod(i,4.)<1.?vec3(1.,.62,.28):mod(i,4.)<2.?vec3(1.,.36,.36):mod(i,4.)<3.?vec3(.32,.78,.92):vec3(1.,.82,.52);
    c+=l*disc*(.24+.20*NIGHT)*(.75+.25*sin(T*.3*(1.+a)+i*2.));}
  return c+shine(u)*.25;}
/* Drops on the pane: how far each one bends the street, and how much of it is there. */
vec3 drops(vec2 u,float size,float fall,float seed){
  vec2 g=u/size;g.y-=0.;float col=floor(g.x),shift=hash(vec2(col,seed));g.y-=T*fall*(.6+shift)+shift*17.;
  vec2 id=vec2(col,floor(g.y/2.2)),f=vec2(fract(g.x)-.5,(fract(g.y/2.2)-.5)*2.2);float h=hash(id+seed);if(h<.45)return vec3(0.);
  vec2 o=vec2((h-.7)*.9+(fall>0.?.07*sin(u.y*40.+h*9.):0.),(hash(id+seed+3.)-.5)*.8),q=f-o;float r=.13+.17*fract(h*7.);
  q.y*=q.y<0.?.72:1.;float d=length(q),m=smoothstep(r,r*.72,d);
  float tail=fall>0.?smoothstep(r*.55,0.,abs(q.x))*step(q.y,0.)*smoothstep(-1.1,-.1,q.y)*.35:0.;
  return vec3(q/r*m,max(m,tail));}
vec3 scene(vec2 u,float soft){
  vec3 a=drops(u,.030,0.,1.),b=drops(u+.013,.052,.22,2.),e=drops(u,.013,0.,3.)*vec3(1.,1.,.6);vec3 d=a.z>b.z?a:b;d=d.z>e.z?d:e;d*=1.-min(soft*14.,.9);
  vec3 c=street(u-d.xy*.16,mix(.022,.004,d.z)+soft);
  c*=1.+d.z*(.22-.50*smoothstep(-.1,1.,-d.y));c+=d.z*smoothstep(.5,.95,dot(d.xy,vec2(-.55,-.75)))*.42;
  return c;}`;

const GLOW = /* glsl */ `
vec3 scene(vec2 u,float soft){
  vec2 q=vec2(u.x+CAM.x*.03,u.y+CAM.y*.015);
  float a=sin(q.x*1.3+T*.05+1.7*sin(q.y*2.1+T*.04)),b=sin(q.y*2.4-T*.045+1.4*sin(q.x*1.7-T*.03)),w=.5+.5*sin(a*1.6+b*1.3+q.x*1.1);
  vec3 c=mix(TOP,MID,smoothstep(.0,.52,q.y+.12*a));
  c=mix(c,mix(FAR,LOW,.35),smoothstep(.38,.92,q.y+.15*b)*.85);
  float ribbon=q.y-.66-.12*a-.05*b;c=mix(c,mix(LOW,vec3(1.,.72,.62),.25),exp(-ribbon*ribbon*26.)*(.55+.35*w));
  float deep=q.y-.98+.16*b;c=mix(c,NEAR,smoothstep(-.32,.18,deep));
  float cool=length(vec2(q.x*.7+.45-.1*b,q.y-.55-.05*a));c=mix(c,mix(MID,vec3(.42,.32,.86),.45),exp(-cool*cool*9.)*.5);
  return c+stars(u,soft)*.6*smoothstep(.5,.2,u.y)+shine(u)*.35;}`;

const tones = (top: string, middle: string, low: string, far: string, near: string) => ({ top, middle, low, far, near });
const VIOLET = tones('#0b0616', '#1f1033', '#43264f', '#35204a', '#0c0617');
export const WALLPAPERS: { id: string; name: string; glsl: string; mood: Mood }[] = [
  { id: 'dunes', name: 'Dunes', glsl: DUNES, mood: { day: tones('#1f5d6f', '#3f7d82', '#eee6c8', '#92b5a4', '#22433c'), night: VIOLET } },
  { id: 'aurora', name: 'Aurora', glsl: AURORA, mood: { day: tones('#2a4a78', '#4b76a0', '#e4e6e0', '#8fa9c0', '#1f3550'), night: tones('#040817', '#0a1830', '#1c3a50', '#1c2c4a', '#060b18') } },
  { id: 'ocean', name: 'Ocean', glsl: OCEAN, mood: { day: tones('#14508a', '#2f6f9f', '#e9efe0', '#7fb0c8', '#0c3a56'), night: tones('#040a1a', '#0c1e3a', '#24506c', '#1d3a55', '#040c18') } },
  { id: 'clouds', name: 'Above the clouds', glsl: CLOUDS, mood: { day: tones('#1f559c', '#3b73b0', '#f6efe4', '#a9c3dd', '#46618a'), night: tones('#070a20', '#161d42', '#3c4a7a', '#39427a', '#0d1130') } },
  { id: 'pines', name: 'Pine forest', glsl: PINES, mood: { day: tones('#3a5f66', '#5a8080', '#e2e8da', '#93aea6', '#142c26'), night: tones('#04100f', '#0c2425', '#24484a', '#1b3a3a', '#030b0a') } },
  { id: 'rain', name: 'Rain', glsl: RAIN, mood: { day: tones('#3a4759', '#566476', '#9aa5ac', '#6a7888', '#1f2733'), night: tones('#070a15', '#151c30', '#3a3348', '#232a44', '#070914') } },
  { id: 'glow', name: 'Glow', glsl: GLOW, mood: { day: tones('#3a4aa6', '#646cc4', '#ffd2b4', '#b48fc4', '#3d2f78'), night: tones('#090718', '#231449', '#5a2f6a', '#3a1f63', '#0b0720') } },
];
export type WallpaperId = string;
