// Only loaded on about.html: the scan must reach it by following the link.
const ping = document.getElementById('ping');
ping.addEventListener('mouseenter', () => {
  ping.style.letterSpacing = '0.1em';
});
