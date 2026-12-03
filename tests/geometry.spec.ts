import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GeoMerger, makeShaftDoor } from '../src/world/props';

test('圆角家具和普通构件合批后均保留几何', () => {
  const merger = new GeoMerger();
  const box = new THREE.BoxGeometry(1, 1, 1);
  const rounded = new RoundedBoxGeometry(1, 1, 1, 2, 0.05);
  merger.add(box, new THREE.Matrix4(), 'same');
  merger.add(rounded, new THREE.Matrix4().makeTranslation(2, 0, 0), 'same');
  const result = merger.build(() => new THREE.MeshStandardMaterial());
  expect(result).toHaveLength(1);
  expect(result[0].geometry.attributes.position.count).toBe(box.index!.count + rounded.attributes.position.count);
});

test('电梯厅门打开后门洞可穿透，门框不会堵住开口', () => {
  const door = makeShaftDoor(1.1, 2.2);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 1.1, 1), new THREE.Vector3(0, 0, -1));
  door.group.updateMatrixWorld(true);
  expect(ray.intersectObject(door.group).length).toBeGreaterThan(0);
  door.setOpening(1);
  door.group.updateMatrixWorld(true);
  expect(ray.intersectObject(door.group)).toHaveLength(0);
});
