// The glass behind the plans took 265 ms to start the first time: its shader holds eight
// scenes, and the scene is looked up fifteen times per pixel, so every one of them was built
// fifteen times for the one that shows. With the scene written in as a constant the compiler
// leaves the other seven out: 120 ms, the same picture (22 of 12.7 million values differ, by 1/255).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONCEPTS, FRAGMENT_SHADER } from '../lenticular.ts';
import { buildGlass, drawGlassOnce, fragmentFor } from '../glassProgram.ts';

const count = (s, part) => s.split(part).length - 1;

/** A WebGL that writes down what it is asked for. */
function fakeGl({ compiles = true, links = true, renderer = 'ANGLE Metal' } = {}) {
  const log = [], sources = [];
  const known = {
    createShader: (k) => ({ k }), createProgram: () => ({}), shaderSource: (_s, src) => sources.push(src),
    getShaderParameter: () => compiles, getProgramParameter: () => links, getShaderInfoLog: () => 'bad', getProgramInfoLog: () => 'bad',
    getExtension: (n) => n === 'WEBGL_lose_context' ? { loseContext: () => log.push('given back') } : { UNMASKED_RENDERER_WEBGL: 'gpu' },
    getParameter: () => renderer, getAttribLocation: () => 0,
  };
  const gl = new Proxy(known, { get: (t, k) => t[k] ?? (/^[A-Z_0-9]+$/.test(k) ? k : (...a) => { log.push(k); return a.length ? undefined : null; }) });
  return { gl, log, sources };
}

test('the shader holds one scene, written in as a constant, for each of the eight', () => {
  for (const line of ['uniform int uConcept;', 'uniform float uHasImg;']) assert.equal(count(FRAGMENT_SHADER, line), 1, line);
  for (const { index } of CONCEPTS) for (const picture of [false, true]) {
    const src = fragmentFor(index, picture);
    assert.equal(count(src, `const int uConcept = ${index};`), 1);
    assert.equal(count(src, `const float uHasImg = ${picture ? '1.0' : '0.0'};`), 1);
    assert.doesNotMatch(src, /uniform int uConcept|uniform float uHasImg/);
    assert.equal(src.length - FRAGMENT_SHADER.length < 20, true, 'nothing else is touched');
  }
});

test('a shader that does not compile or link gives no program', (t) => {
  t.mock.method(console, 'error', () => {});
  assert.ok(buildGlass(fakeGl().gl, 5, false));
  assert.equal(buildGlass(fakeGl({ compiles: false }).gl, 5, false), null);
  assert.equal(buildGlass(fakeGl({ links: false }).gl, 5, false), null);
});

test('drawn once ahead: the same shader, one drawing that is waited for, and the context given back', () => {
  const { gl, log, sources } = fakeGl();
  drawGlassOnce('aurora', () => ({ getContext: () => gl }));
  assert.ok(sources.includes(fragmentFor(5, false)));
  const at = (k) => log.indexOf(k);
  assert.ok(at('drawArrays') >= 0 && at('readPixels') > at('drawArrays') && at('given back') > at('readPixels'), log.join(' '));
});

test('without a graphics card, or when anything goes wrong, nothing happens', (t) => {
  t.mock.method(console, 'error', () => {});
  const soft = fakeGl({ renderer: 'SwiftShader' });
  drawGlassOnce('aurora', () => ({ getContext: () => soft.gl }));
  assert.equal(soft.log.includes('drawArrays'), false);
  drawGlassOnce('aurora', () => ({ getContext: () => null }));
  drawGlassOnce('aurora', () => { throw new Error('no canvas'); });
  const bad = fakeGl({ compiles: false });
  drawGlassOnce('aurora', () => ({ getContext: () => bad.gl }));
  assert.equal(bad.log.at(-1), 'given back');
});

test('the backdrop builds the same shader, and anew when it gets another scene', () => {
  const src = readFileSync(new URL('../LenticularGlass.tsx', import.meta.url), 'utf8');
  assert.match(src, /buildGlass\(gl, def\.index, hasPicture\)/);
  assert.match(src, /\}, \[def\.index, hasPicture\]\);/);
  assert.doesNotMatch(src, /FRAGMENT_SHADER/);
});
