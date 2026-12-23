/** Plató: el fondo de Moonly OBS. Focos que cortan la niebla y se encienden en directo (uMood). */
export const PLATO = `
vec3 wall(vec2 uv,vec2 m,float s,float t){
  vec2 p=uv-m*.3-vec2(0.,s*.22);
  float w=.5*uRes.x/uRes.y,px=1./uRes.y;
  float haze=fbm(p*vec2(2.6,4.2)+vec2(t*.07,-t*.045)+.6*noise(p*3.-t*.05));
  float wisps=.3+1.5*smoothstep(.32,.7,haze);
  float ground=-.33;                                     // donde el suelo se junta con la pared
  float below=smoothstep(ground+.004,ground-.004,p.y);
  vec3 col=uBase+uTint*.05*wisps*smoothstep(-.6,.5,p.y);
  col=mix(col,uBase*1.25+uTint*.03*smoothstep(-.6,ground,p.y),below);
  for(int i=0;i<4;i++){
    float k=float(i),h=fract(k*.618+.2);
    vec2 L=vec2(w*(-.2+k*.34),.462-.012*h);
    float a=(.34-k*.23)+.2*sin(t*(.09+.03*h)+k*2.3);
    vec2 dir=vec2(sin(a),-cos(a)),q=p-L;
    float al=dot(q,dir),si=dot(q,vec2(-dir.y,dir.x));
    float power=(.55+.45*h)*(.8+.2*sin(t*.23+k*4.))*mix(1.,1.6,uMood);
    vec3 tone=mix(uTint,uAcc,.35+.4*h);
    // Haz: canto nítido por fuera, corazón más claro, y se cansa con la distancia.
    float half_=.013+max(al,0.)*.15,e=abs(si)/half_;
    float beam=smoothstep(1.,.86,e)*(.55+.45*(1.-e*e))*smoothstep(0.,.02,al)*exp(-al*1.35);
    col+=tone*beam*wisps*power*.5*(1.-below)*(.2+.8*smoothstep(ground,ground+.13,p.y));
    col+=uLit*exp(-e*e*7.)*smoothstep(0.,.02,al)*exp(-al*4.5)*power*.2*(1.-below);
    // Charco de luz en el suelo.
    float reach=(L.y-ground+.05)/max(cos(a),.3);
    vec2 g=(p-(L+dir*reach))/vec2(.013+reach*.17,.03);
    col+=mix(tone,uLit,.16)*(smoothstep(1.,.72,length(g))*.7+.45*exp(-dot(g,g)*.35))*power*.2*(.4+haze)*below;
    // Cuerpo del foco y su lente.
    float body=max(abs(si)-.0135+.10*min(0.,al+.012),max(al,-al-.045));
    col=mix(col,uBase*1.5+tone*.07,smoothstep(px,-px,body));
    col+=tone*.35*smoothstep(1.6*px,0.,abs(body))*step(si*dir.x,.002);
    col+=uLit*smoothstep(px,-px,length(vec2(si/.0125,(al-.001)/.0032))*.0032-.0032)*power*.6;
  }
  // Barra de la que cuelgan: dos tubos y su celosía.
  float y=p.y-.486,z=abs(fract(p.x*13.)-.5)*2.;
  float bar=min(abs(abs(y)-.012)-.0018,max(abs(y-(z-.5)*.024)-.0011,abs(y)-.012));
  col=mix(col,uBase*1.6+uTint*.2,smoothstep(px,-px,bar));
  return col;
}
`
