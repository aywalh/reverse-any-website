// Module script: Three.js scene with a .glb model and a custom fragment shader.
import * as THREE from 'three';
import { GLTFLoader } from './vendor/addons/loaders/GLTFLoader.js';

const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, canvas.width / canvas.height, 0.1, 100);
camera.position.set(0, 0, 4);
scene.add(new THREE.HemisphereLight(0xffffff, 0x222233, 2));

const uniforms = {
  uTime: { value: 0 },
  uMouse: { value: new THREE.Vector2(0.5, 0.5) },
};
const backdrop = new THREE.Mesh(
  new THREE.PlaneGeometry(6, 4),
  new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uTime;
      uniform vec2 uMouse;
      varying vec2 vUv;
      void main() {
        float d = distance(vUv, uMouse);
        vec3 col = 0.5 + 0.5 * cos(uTime + vUv.xyx * 3.0 + vec3(0.0, 2.0, 4.0));
        gl_FragColor = vec4(col * smoothstep(0.9, 0.1, d), 1.0);
      }`,
  }),
);
backdrop.position.z = -1;
scene.add(backdrop);

let model;
new GLTFLoader().load('assets/model.glb', (gltf) => {
  model = gltf.scene;
  scene.add(model);
});

canvas.addEventListener('pointermove', (e) => {
  uniforms.uMouse.value.set(e.offsetX / canvas.width, 1 - e.offsetY / canvas.height);
});

function tick(t) {
  uniforms.uTime.value = t / 1000;
  if (model) model.rotation.y = t / 1500;
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
