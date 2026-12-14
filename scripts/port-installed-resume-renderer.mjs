import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const INSTALLED_RENDERER_PATH = 'dist/assets/NativelyInterface-ALD6kbx1.js';
export const INSTALLED_PRELOAD_PATH = 'dist-electron/electron/preload.js';
export const INSTALLED_RESUME_HELPER_PATH = 'dist/assets/chat-resume-installed.js';
export const INSTALLED_RENDERER_SHA256 = '100bad8c6470fdc87c43c80a932c734ebad278b8045c7dc6bbf4d6faae26a79a';
export const INSTALLED_PRELOAD_SHA256 = '8c762fa40314384e7284be156036b4e08f1674bb304e48c4046d60d74cd6b070';

function checkedSource(source, expectedHash, member) {
  if (typeof source !== 'string') throw new TypeError(`${member}: expected UTF-8 source text`);
  const actual = createHash('sha256').update(source).digest('hex');
  if (actual !== expectedHash) throw new Error(`${member}: unsupported source SHA256 ${actual}`);
}

function replaceOnce(source, before, after, label) {
  const offset = source.indexOf(before);
  if (offset < 0 || source.indexOf(before, offset + before.length) !== -1) {
    throw new Error(`Installed resume patch: expected exactly one ${label} anchor`);
  }
  return source.slice(0, offset) + after + source.slice(offset + before.length);
}

/** Pure, fail-closed patch of the original 3.3.1 chunk. Never rebuild its App graph. */
export function transformInstalledRenderer(source) {
  checkedSource(source, INSTALLED_RENDERER_SHA256, INSTALLED_RENDERER_PATH);
  const edits = [
    [
      'import{useT as Zt}from"./i18n-Cr3CUpI0.js";',
      'import{useT as Zt,useLanguage as __nativelyResumeLanguage}from"./i18n-Cr3CUpI0.js";import{createInstalledResumeBindings as __nativelyResumeBindings}from"./chat-resume-installed.js";',
      'installed language import',
    ],
    [
      'const Ai={',
      'const{useChatResume:__nativelyUseResume,ResumeAttachment:__nativelyResumeWidget}=__nativelyResumeBindings(o,s);const Ai={',
      'helper initialization',
    ],
    [
      'Fg=({onMeetingEnded:n,overlayOpacity:r=uf,interfaceTheme:i="default"})=>{const u=',
      'Fg=({onMeetingEnded:n,overlayOpacity:r=uf,interfaceTheme:i="default"})=>{const[__nativelyResumeState,__nativelyResume]=__nativelyUseResume(),{lang:__nativelyResumeLang}=__nativelyResumeLanguage();const u=',
      'real Fg overlay component',
    ],
    [
      'onSessionReset(t=>{console.log("[NativelyInterface] Resetting session state...")',
      'onSessionReset(t=>{__nativelyResume.clear();console.log("[NativelyInterface] Resetting session state...")',
      'session reset (leave resumedChat restoration intact)',
    ],
    [
      'Ea=o.useCallback(()=>{_r(),',
      'Ea=o.useCallback(()=>{__nativelyResume.clear();_r(),',
      'local chat reset',
    ],
    [
      'const oi=o.useCallback(async({source:e,currentRequest:t,imagePaths:a,pageContext:l,transcript:d,userMessageId:h})=>',
      'const oi=o.useCallback(async({source:e,currentRequest:t,imagePaths:a,pageContext:l,transcript:d,userMessageId:h,referenceContext:__nativelyReferenceContext})=>',
      'shared DirectAssist optional argument',
    ],
    [
      '...d?{transcript:d}:{}});if(F.current?.requestId!==w)return;',
      '...d?{transcript:d}:{},...__nativelyReferenceContext!==void 0?{referenceContext:__nativelyReferenceContext}:{}});if(F.current?.requestId!==w)return;',
      'shared DirectAssist request',
    ],
    [
      'an.current=!0,cs.current={text:t,atMs:a},ft.trackChatQuestionSent(),he("");let d=De;for(const y of await ln.current.settle())',
      'an.current=!0,cs.current={text:t,atMs:a};const __nativelyResumeReference=__nativelyResume.getSnapshot().attachment?.content;ft.trackChatQuestionSent(),he("");let d=De;for(const y of await ln.current.settle())',
      'accepted typed submit BEFORE original pending-image await',
    ],
    [
      'imagePaths:d.map(k=>k.path),pageContext:y,userMessageId:h})',
      'imagePaths:d.map(k=>k.path),pageContext:y,userMessageId:h,...__nativelyResumeReference!==void 0?{referenceContext:__nativelyResumeReference}:{}})',
      'typed DirectAssist call only',
    ],
    [
      'window.electronAPI.streamGeminiChat(t||"Analyze this screenshot",d.length>0?d.map(y=>y.path):void 0,w)',
      'window.electronAPI.streamGeminiChat(t||"Analyze this screenshot",d.length>0?d.map(y=>y.path):void 0,w,__nativelyResumeReference!==void 0?{referenceContext:__nativelyResumeReference}:void 0)',
      'typed stream fourth options (history unchanged)',
    ],
    [
      'surfaceStyle:me.subtleStyle,iconStyle:me.iconStyle,isLightTheme:u,t:p}),s.jsxs("div",{className:"relative group","data-stealth-engage":"true",onDragOver:',
      'surfaceStyle:me.subtleStyle,iconStyle:me.iconStyle,isLightTheme:u,t:p}),s.jsx(__nativelyResumeWidget,{state:__nativelyResumeState,controller:__nativelyResume,lang:__nativelyResumeLang,controlClassName:eu,controlStyle:me.controlStyle}),s.jsxs("div",{className:"relative group","data-stealth-engage":"true",onDragOver:',
      'controls between original screenshot tray and original input',
    ],
  ];
  for (const [before, after, label] of edits) source = replaceOnce(source, before, after, label);
  return source;
}

/** The original four-argument stream bridge is already correct; add only the picker. */
export function transformInstalledPreload(source) {
  checkedSource(source, INSTALLED_PRELOAD_SHA256, INSTALLED_PRELOAD_PATH);
  return replaceOnce(source, '  // Streaming Chat\n  streamGeminiChat:',
    '  chatSelectResume: () => import_electron.ipcRenderer.invoke("chat:select-resume"),\n  // Streaming Chat\n  streamGeminiChat:',
    'preload streaming bridge');
}

/** One new ASAR member. Bundles only the tiny widget and existing memory controller. */
export async function buildInstalledResumeRendererHelper() {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./lib/installed-chat-resume.mjs', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    minify: true,
    legalComments: 'none',
    sourcemap: false,
  });
  return { path: INSTALLED_RESUME_HELPER_PATH, content: result.outputFiles[0].text };
}
