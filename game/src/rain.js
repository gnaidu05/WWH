import * as THREE from 'three';

// Cheap camera-following rain: a box of short vertical streaks that fall and
// wrap, kept centred on the camera so it always fills the view.
export class Rain {
  constructor(scene, count = 2600) {
    this.N = count; this.area = 70; this.h = 44; this.speed = 60;
    this.drops = new Array(count);
    const pos = new Float32Array(count * 2 * 3);
    for (let i = 0; i < count; i++) {
      const d = { x: (Math.random() - 0.5) * this.area, z: (Math.random() - 0.5) * this.area, y: Math.random() * this.h, len: 0.9 + Math.random() * 0.8 };
      this.drops[i] = d;
      pos[i * 6] = d.x; pos[i * 6 + 1] = d.y; pos[i * 6 + 2] = d.z;
      pos[i * 6 + 3] = d.x; pos[i * 6 + 4] = d.y - d.len; pos[i * 6 + 5] = d.z;
    }
    this.pos = pos;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.mesh = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xb2bccb, transparent: true, opacity: 0.32, fog: true }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 5;
    scene.add(this.mesh);
  }
  update(dt, camera) {
    const dy = this.speed * Math.min(dt, 0.05), p = this.pos;
    for (let i = 0; i < this.N; i++) {
      const d = this.drops[i];
      d.y -= dy; if (d.y < -2) { d.y = this.h + Math.random() * 6; }
      p[i * 6 + 1] = d.y; p[i * 6 + 4] = d.y - d.len;
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.position.set(camera.position.x, camera.position.y - this.h * 0.35, camera.position.z);
  }
}
