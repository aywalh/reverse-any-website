// Classic script: GSAP tween, ScrollTrigger reveal, JS hover, custom cursor, two sounds.
gsap.registerPlugin(ScrollTrigger);

gsap.from('.hero-title', { y: 60, opacity: 0, duration: 1.2, ease: 'power3.out' });

gsap.from('.reveal h2', {
  y: 80,
  opacity: 0,
  duration: 0.9,
  ease: 'power2.out',
  scrollTrigger: { trigger: '.reveal', start: 'top 85%' },
});

const glow = document.getElementById('glow');
glow.addEventListener('mouseenter', () => {
  glow.classList.add('is-glowing');
});
glow.addEventListener('mouseleave', () => {
  glow.classList.remove('is-glowing');
});

const cursor = document.getElementById('cursor');
window.addEventListener('mousemove', (e) => {
  cursor.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
});

document.getElementById('click-sound').addEventListener('click', () => {
  const sfx = new Audio('assets/click.mp3');
  sfx.play();
});

let ctx;
document.getElementById('synth-sound').addEventListener('click', () => {
  ctx = ctx || new AudioContext();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(660, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(220, ctx.currentTime + 0.25);
  gain.gain.setValueAtTime(0.4, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 0.3);
});
