// The name of one file or folder that every Windows folder takes as it is. An empty name is refused here. Its type and its
// greatest length are for each caller to check.
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9¹²³])$/i;

export function portableName(s: string) {
  return s !== '' && s === s.trim() && !s.endsWith('.') &&
    !/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s) &&
    !reserved.test(s.split('.')[0].trimEnd());
}

// Hidden from automatic discovery and not offered as new folders. An existing folder
// explicitly chosen by the owner may still be a project, and attachments have no such rule.
export const ignoredProjectFolder = /^(?:\.|node_modules$|bin$|obj$|vendor$|dist$|build$|target$|__pycache__$|appdata$|windows$|program files(?: \(x86\))?$|programdata$|\$recycle.bin$|system volume information$)/i;
