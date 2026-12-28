import { edgeOf, type Light } from './scene.ts';
import { COMMON, WALLPAPERS, type WallpaperId } from './wallpapers.ts';

/** A pane of glass: its place in CSS pixels, how round its corners are, and how much of its own colour covers what is behind. */
export interface Pane { x: number; y: number; w: number; h: number; round: number; tint: number }
/** The panels of the desktop, and as many widgets as fit on a large screen. */
export const PANES = 20;
/** How dark the background gets behind all apps. */
export const DIMMED = 0.36;

/** The background, and glass in front of it that bends and tints it. Panes that come close flow into one another. */
const GLASS = /* glsl */ `
uniform vec4 P[${PANES}]; uniform vec2 Q[${PANES}]; uniform int N; uniform float L, DARK, DIM, FADE; uniform vec3 EDGE;
vec3 wall(vec2 p,float soft){vec3 c=scene(vec2((p.x-R.x*.5)/R.y,p.y/R.y),soft);c=max(mix(vec3(dot(c,vec3(.3,.59,.11))),c,1.2),0.);return FADE>0.?mix(EDGE,c,smoothstep(0.,FADE,p.y)):c;}
float box(vec2 p,vec4 r,float round){float q=min(round,min(r.z,r.w));vec2 a=abs(p-r.xy)-r.zw+q,m=max(a,0.);return pow(pow(m.x,2.5)+pow(m.y,2.5),.4)+min(max(a.x,a.y),0.)-q;}
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float field(vec2 p){float d=1e4;for(int i=0;i<${PANES};i++){if(i>=N)break;d=smin(d,box(p,P[i],Q[i].x),16.);}return d;}
void main(){
  vec2 p=vec2(gl_FragCoord.x,R.y*D-gl_FragCoord.y)/D;float d=field(p);vec3 c;
  if(d<0.){
    vec2 n=normalize(vec2(field(p+vec2(1.,0.))-field(p-vec2(1.,0.)),field(p+vec2(0.,1.))-field(p-vec2(0.,1.)))+1e-5);
    float w=0.,tint=0.;for(int i=0;i<${PANES};i++){if(i>=N)break;float g=exp(-max(box(p,P[i],Q[i].x),0.)/6.);w+=g;tint+=g*Q[i].y;}tint/=max(w,.001);
    float t=clamp(-d/24.,0.,1.),lens=(1.-t)*(1.-t),sf=.014+.05*tint*t+SOFT;vec2 o=n*lens*46.;
    if(lens>.12)c=vec3(wall(p+o*1.16,sf).r,wall(p+o,sf).g,wall(p+o*.84,sf).b);else c=wall(p+o,sf);
    c*=1.-DIM;c=mix(c,mix(vec3(1.,.985,.97),vec3(.10,.065,.15),DARK),tint)+.05*(1.-DARK*.5);
    vec2 l=vec2(cos(L),sin(L));float sp=pow(max(dot(n,l),0.),2.5)+.65*pow(max(-dot(n,l),0.),2.5);
    c+=smoothstep(1.25,.1,abs(d+.9))*(.14+.66*sp)*mix(1.,.72,DARK)+lens*lens*.16*sp;
  }else c=wall(p,SOFT)*(1.-DIM)*(1.-.26*exp(-max(field(p-vec2(0.,9.)),0.)/20.));
  gl_FragColor=vec4(c+(hash(gl_FragCoord.xy*.013+fract(T))-.5)/160.,1.);
}`;

export interface Frame { width: number; height: number; time: number; camera: { x: number; y: number }; light: Light; /** 0 to 1: how blurred and dimmed the background is. */ calm: number; /** Over how many pixels the background comes out of the one colour at its upper edge. */ fade: number; /** 0 light glass, 1 dark glass. */ dark: number; panes: Pane[] }
type Program = { it: WebGLProgram; at: (name: string) => WebGLUniformLocation | null };
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

export class Glass {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private programs = new Map<WallpaperId, Program>();
  private lost = false;
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; this.programs.clear(); });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.begin(); });
    this.begin();
  }
  /** False where the browser has no WebGL: the page then draws a plain sky and its own panes. */
  get works() { return this.gl !== null; }
  private begin() {
    const gl = (this.gl = this.canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' }));
    if (!gl) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  private program(id: WallpaperId): Program | null {
    const known = this.programs.get(id);
    if (known) return known;
    const gl = this.gl!;
    const it = gl.createProgram();
    const part = (type: number, source: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, source); gl.compileShader(s); gl.attachShader(it, s); return s; };
    part(gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}');
    const fragment = part(gl.FRAGMENT_SHADER, COMMON + WALLPAPERS.find((w) => w.id === id)!.glsl + GLASS);
    gl.bindAttribLocation(it, 0, 'a');
    gl.linkProgram(it);
    if (!gl.getProgramParameter(it, gl.LINK_STATUS)) {
      if (!gl.isContextLost()) { console.error(`The background "${id}" cannot be drawn: ${gl.getShaderInfoLog(fragment) ?? ''}`); this.gl = null; }
      return null;
    }
    const places = new Map<string, WebGLUniformLocation | null>();
    const program = { it, at: (name: string) => { if (!places.has(name)) places.set(name, gl.getUniformLocation(it, name)); return places.get(name)!; } };
    this.programs.set(id, program);
    return program;
  }
  draw(id: WallpaperId, f: Frame, sharpness = Math.min(devicePixelRatio, Math.sqrt(3.4e6 / (f.width * f.height)))) {
    if (!this.gl || this.lost) return;
    const p = this.program(id);
    const gl = this.gl;
    if (!p || !gl) return;
    const [w, h] = [Math.max(1, Math.round(f.width * sharpness)), Math.max(1, Math.round(f.height * sharpness))];
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.it);
    const one = (name: string, x: number) => gl.uniform1f(p.at(name), x);
    const two = (name: string, x: number, y: number) => gl.uniform2f(p.at(name), x, y);
    for (const [name, key] of [['TOP', '--top'], ['MID', '--middle'], ['LOW', '--low'], ['FAR', '--far'], ['NEAR', '--near']] as const) gl.uniform3fv(p.at(name), rgb(f.light.colors[key]!));
    gl.uniform3fv(p.at('EDGE'), rgb(edgeOf(f.light.colors['--top']!))); one('FADE', f.fade);
    two('R', f.width, h / sharpness); two('CAM', f.camera.x, f.camera.y);
    two('SUN', (f.light.sun.x / 100) * f.width, (f.light.sun.y / 100) * f.height); two('MOON', (f.light.moon.x / 100) * f.width, (f.light.moon.y / 100) * f.height);
    one('D', sharpness); one('T', (f.time % 5000) + 40); one('SOFT', 0.05 * f.calm); one('DIM', DIMMED * f.calm); one('STARS', f.light.stars); one('NIGHT', f.light.night); one('DARK', f.dark); one('L', -2.1 + f.camera.x * 0.7);
    const there = f.panes.filter((a) => a.w > 2 && a.h > 2).slice(0, PANES);
    gl.uniform1i(p.at('N'), there.length);
    there.forEach((a, i) => { gl.uniform4f(p.at(`P[${i}]`), a.x + a.w / 2, a.y + a.h / 2, a.w / 2, a.h / 2); two(`Q[${i}]`, a.round, a.tint); });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /** Gives the graphics card back what this one used. */
  end() { this.gl?.getExtension('WEBGL_lose_context')?.loseContext(); this.gl = null; }
}
