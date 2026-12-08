const tiltCards = document.querySelectorAll('.tilt');
const tiltConfig = { maxRotateX: 12, maxRotateY: 12, perspective: 800, scale: 1.04, easing: 'power2.out', duration: 0.45 };
tiltCards.forEach((card) => {
  card.addEventListener('mouseenter', () => {
    gsap.to(card, { rotateX: tiltConfig.maxRotateX, rotateY: tiltConfig.maxRotateY, scale: tiltConfig.scale, transformPerspective: tiltConfig.perspective, duration: tiltConfig.duration, ease: tiltConfig.easing });
  });
  card.addEventListener('mouseleave', () => {
    gsap.to(card, { rotateX: 0, rotateY: 0, scale: 1, duration: tiltConfig.duration, ease: tiltConfig.easing });
  });
});
