import { createChatResumeAttachment, EMPTY_CHAT_RESUME_STATE } from '../../src/components/overlay/chatResumeAttachment.ts';

// React and JSX belong to the installed renderer. This module never imports a
// second React, the source overlay, App, providers, or renderer persistence.
export function createInstalledResumeBindings(React, jsx) {
  function useChatResume() {
    const [state, setState] = React.useState(EMPTY_CHAT_RESUME_STATE);
    const [controller] = React.useState(() => createChatResumeAttachment(setState));
    React.useEffect(() => () => controller.dispose(), [controller]);
    return [state, controller];
  }

  function ResumeAttachment({ state, controller, lang, controlClassName, controlStyle }) {
    const text = (english, chinese) => lang === 'zh' ? chinese : english;
    const helpId = React.useId();
    return jsx.jsxs('div', {
      'data-testid': 'chat-resume-attachment',
      className: 'mb-2 space-y-1',
      style: { minWidth: 0 },
      children: [
        jsx.jsxs('div', {
          className: 'flex items-center gap-2 min-w-0',
          children: [
            jsx.jsx('button', {
              type: 'button',
              disabled: state.loading,
              onClick: () => void controller.select(() => window.electronAPI.chatSelectResume()),
              'aria-describedby': helpId,
              className: `flex shrink-0 items-center gap-1.5 px-2 h-7 border rounded-[9px] text-[11px] font-medium interaction-base interaction-press disabled:opacity-50 disabled:cursor-wait ${controlClassName || ''}`,
              style: controlStyle,
              children: state.loading
                ? text('Reading resume…', '正在读取简历…')
                : state.attachment
                  ? text('Replace resume', '替换简历')
                  : text('Attach resume', '上传简历'),
            }),
            jsx.jsx('span', {
              className: 'min-w-0 flex-1 truncate text-[11px] overlay-text-secondary',
              'aria-live': 'polite',
              children: state.attachment?.fileName,
            }),
            (state.attachment || state.loading) && jsx.jsx('button', {
              type: 'button',
              onClick: controller.clear,
              'aria-label': text('Remove resume from future requests', '从后续请求中移除简历'),
              className: 'w-7 h-7 shrink-0 rounded-[9px] flex items-center justify-center interaction-base interaction-press overlay-bare-icon',
              children: jsx.jsx('span', { 'aria-hidden': true, children: '×' }),
            }),
          ],
        }),
        jsx.jsx('p', {
          id: helpId,
          className: 'text-[10px] leading-relaxed overlay-text-muted',
          children: text(
            'TXT, DOCX, or text-based PDF. Parsed locally; sent to the selected model with typed questions in this chat. Removal affects future requests.',
            '支持 TXT、DOCX、文字型 PDF。本地解析，文字提问时发给当前所选模型；移除仅影响后续请求。',
          ),
        }),
        state.error && jsx.jsxs('p', {
          role: 'alert',
          className: 'text-[11px] leading-relaxed text-red-400 break-words',
          children: [
            state.error.message || text('Could not read this resume.', '无法读取此简历。'),
            state.error.previousRetained && text(' Your previous resume is still attached.', ' 原简历仍保留。'),
          ],
        }),
      ],
    });
  }

  return { useChatResume, ResumeAttachment };
}
