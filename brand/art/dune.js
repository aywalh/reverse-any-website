// The desert in every picture is computed, not photographed: a ray-marched dune field.
const VS='#version 300 es\nin vec2 a;void main(){gl_Position=vec4(a,0,1);}';
const HEAD='#version 300 es\nprecision highp float;out vec4 o;uniform vec2 R;uniform float K;float H(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}float N(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(H(i),H(i+vec2(1,0)),f.x),mix(H(i+vec2(0,1)),H(i+1.),f.x),f.y);}float F(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*N(p);p=p*2.03+7.;a*=.5;}return s;}';
const DUNE=HEAD+`
float ridge(vec2 p){float w=p.x*.42+p.y*.16+F(p*.22)*3.4;float f=fract(w);float s=f<.72?f/.72:(1.-f)/.28;return s*s*(3.-2.*s);}
float h(vec2 p){if(K<.5)p=p*.42+vec2(2.,5.);float z=K<.5?1.75:1.;return z*(ridge(p)*1.05*(.45+N(p*.17+3.))+(K<.5?N(p*.5)*.3:F(p*.5)*.35)+ridge(p*.31+9.)*1.9);}
float hd(vec2 p){return h(p)+(K<.5?sin(p.y*22.+p.x*7.+F(p*1.3)*9.)*.006:sin(p.x*34.+F(p*2.)*16.)*.0035)+N(p*60.)*.003;}
void main(){vec2 u=(gl_FragCoord.xy-.5*R)/R.y;float k=K;
 vec3 sun=normalize(k<.5?vec3(.95,.30,.62):k<1.5?vec3(-.7,.35,.6):k<2.5?vec3(.5,.55,.9):k<3.5?vec3(-.9,.18,.5):k<4.5?vec3(.2,.12,1.):vec3(.4,.6,1.));
 vec3 lo=k<.5?vec3(.93,.52,.28):k<1.5?vec3(.86,.68,.48):k<2.5?vec3(.16,.22,.31):k<3.5?vec3(.80,.36,.22):k<4.5?vec3(.95,.62,.34):vec3(.10,.13,.19);
 vec3 hi=k<.5?vec3(.13,.11,.15):k<1.5?vec3(.30,.40,.46):k<2.5?vec3(.03,.045,.08):k<3.5?vec3(.16,.09,.12):k<4.5?vec3(.28,.17,.17):vec3(.015,.02,.035);
 vec3 sc=k<2.5&&k>1.5||k>4.5?vec3(.42,.50,.62):vec3(1.,.62,.36);
 vec3 ro=vec3(k*13.,0.,k*7.);ro.y=h(ro.xz)+(K<.5?2.1:1.55);for(int i=1;i<6;i++)ro.y=max(ro.y,h(ro.xz+vec2(0.,float(i)*.6))+.75);
 vec3 rd=normalize(vec3(u.x,u.y+(k<.5?.03:.02),1.25));
 float t=.05,hit=0.;for(int i=0;i<420;i++){vec3 p=ro+rd*t;float d=p.y-h(p.xz);if(d<.0015*t){hit=1.;break;}t+=max(d*.32,.004*t);if(t>70.)break;}
 float s=max(dot(rd,sun),0.);vec3 sky=mix(lo,hi,pow(clamp(rd.y*1.9+.05,0.,1.),.55));sky+=sc*(pow(s,9.)*.22+pow(s,90.)*.35);sky+=sc*smoothstep(.9991,.9994,s)*1.1;
 if(k>4.5||k<2.5&&k>1.5){vec2 g=floor(gl_FragCoord.xy/2.);sky+=step(.9975,H(g))*H(g+3.)*.9*smoothstep(0.,.2,rd.y);}
 vec3 c=sky;if(hit>.5){vec3 p=ro+rd*t;vec2 e=vec2(.004+.0015*t,0);vec3 n=normalize(vec3(hd(p.xz-e.xy)-hd(p.xz+e.xy),2.*e.x,hd(p.xz-e.yx)-hd(p.xz+e.yx)));
  float sh=1.;float q=.04;for(int i=0;i<60;i++){vec3 a=p+n*.02+sun*q;float d=a.y-h(a.xz);sh=min(sh,9.*d/q);q+=max(d*.5,.03);if(sh<.0||q>9.)break;}sh=clamp(sh,0.,1.);
  float l=max(dot(n,sun),0.);vec3 al=vec3(.78,.50,.32);c=al*(sc*l*sh*2.1+mix(hi,lo,.35)*(.35+.3*n.y))+sc*pow(max(dot(reflect(-sun,n),-rd),0.),18.)*.12*sh;c=mix(c,sky,1.-exp(-t*t*.0011));}
 c=c/(1.+c*.35);c=pow(c,vec3(.86));c*=1.-.35*dot(u,u);c+=(H(gl_FragCoord.xy)-.5)*.022;o=vec4(c,1);}`;

function dune(c, k) {
  const g = c.getContext('webgl2', { preserveDrawingBuffer: true }), p = g.createProgram();
  for (const [t, src] of [[g.VERTEX_SHADER, VS], [g.FRAGMENT_SHADER, DUNE]]) {
    const q = g.createShader(t); g.shaderSource(q, src); g.compileShader(q);
    if (!g.getShaderParameter(q, g.COMPILE_STATUS)) throw g.getShaderInfoLog(q);
    g.attachShader(p, q);
  }
  g.linkProgram(p); g.useProgram(p); g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
  g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0); g.viewport(0, 0, c.width, c.height);
  g.uniform2f(g.getUniformLocation(p, 'R'), c.width, c.height); g.uniform1f(g.getUniformLocation(p, 'K'), k);
  g.drawArrays(g.TRIANGLES, 0, 3); g.finish();
}
