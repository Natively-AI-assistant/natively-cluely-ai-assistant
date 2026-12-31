// What draws the reeded glass (LenticularGlass.tsx): the WebGL context and the shader.
// `lenticular.ts` stays the website's file, unchanged; the scene is written into its shader here.
import { conceptById, FRAGMENT_SHADER, VERTEX_SHADER, type ConceptId } from './lenticular.ts';

/** How the backdrop asks for its context. The one drawn ahead asks the same way, or it would build something else. */
const ATTRIBUTES: WebGLContextAttributes = { alpha: false, antialias: false, preserveDrawingBuffer: true, failIfMajorPerformanceCaveat: true };

/**
 * A WebGL context, only where a GPU draws it (natively-website
 * src/lib/hardwareWebgl.ts). In software (SwiftShader, llvmpipe: no GPU, or a
 * blocklisted one) the shader would take the renderer's main thread, so null
 * there and the CSS stand-in shows instead.
 */
export function hardwareContext(canvas: HTMLCanvasElement): WebGLRenderingContext | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl', ATTRIBUTES);
  } catch {
    return null;
  }
  if (!gl) return null;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
  if (/swiftshader|llvmpipe|softpipe|software/i.test(gpu)) {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  }
  return gl;
}

/**
 * The shader for one scene. The website's holds all eight and is told which one to draw; it looks the
 * scene up fifteen times per pixel, so the compiler built 120 scenes for the one that shows. As a constant
 * the choice is made while it is read, and the others are left out: 265 to 120 ms at the first start.
 */
export const fragmentFor = (index: number, picture: boolean): string => FRAGMENT_SHADER
  .replace('uniform int uConcept;', `const int uConcept = ${index};`)
  .replace('uniform float uHasImg;', `const float uHasImg = ${picture ? '1.0' : '0.0'};`);

/** The program, in use, with the one triangle that covers the canvas. Null when it cannot be built. */
export function buildGlass(gl: WebGLRenderingContext, index: number, picture: boolean): WebGLProgram | null {
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  };
  const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compile(gl.FRAGMENT_SHADER, fragmentFor(index, picture));
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(prog));
    return null;
  }
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  return prog;
}

/** Draws the glass once out of sight and waits for it: macOS keeps what was built for it, and the first page with it opens at once. */
export function drawGlassOnce(concept: ConceptId, canvas = () => Object.assign(document.createElement('canvas'), { width: 2, height: 2 })): void {
  try {
    const gl = hardwareContext(canvas());
    if (!gl) return;
    if (buildGlass(gl, conceptById(concept).index, false)) {
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* the page that needs it builds it then */ }
}
