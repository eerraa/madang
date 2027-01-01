[English](README.md) | **한국어**

# 마당 스킬 설치

로컬 코딩 도구에는 [스킬 폴더](madang/SKILL.md) 전체를 설치하세요. 설치기가 클라이언트 경로를 연결하므로 고칠 내용은 없습니다. 에이전트는 실행할 때 역할, 방, 접수 기록을 받습니다.

| 쪽 | 내용 |
|---|---|
| `SKILL.md` | 작업자 규칙과 경로 |
| `references/lead.md` | 로컬 리드: 키, 권한, 방 수명 주기 |
| `references/dot.md` | ChatGPT Dot 작업자 |
| `references/agents.md` | 스스로 움직이는 로컬·일손 에이전트 |
| `references/enroll.md` | 자동 임대와 수동 등록 |
| `references/recovery.md` | 오류 코드와 멈춘 작업 |

Dot 작업자를 쓰려면 주인 PC의 **이 PC 설정 → Dot**에서 **Dot 사용**을 켜세요. 모든 Dot에는 **지침과 문구**의 **Dot 공통 지침**을 똑같이 넣습니다.

## 설치

Windows에서는 **이 PC 설정 → 이 PC 에이전트 → 마당 스킬**에서 도구를 고르세요. 내장 Node.js를 씁니다.

그 밖에는 PATH에 Node.js 24.2 이상이 있는 상태에서 `madang.mjs`가 있는 클라이언트 폴더에서 해당 도구의 명령을 실행하세요. `--dry-run`을 붙이면 미리 확인합니다.

| 도구 | 설치 명령 |
|---|---|
| Codex · Pi | `node install-skill.mjs --target "$HOME/.agents/skills" --client "$PWD"` |
| Claude Code | `node install-skill.mjs --target "$HOME/.claude/skills" --client "$PWD"` |
| Antigravity CLI | `node install-skill.mjs --target "$HOME/.gemini/antigravity-cli/skills" --client "$PWD"` |

도구마다 일반 복사본을 설치하며 Codex와 Pi는 `.agents/skills`를 함께 씁니다. Skill ZIP은 압축을 푼 폴더에서 실행하고 `--client`에 기존 CLI 폴더를 지정하세요. 별도 프로필은 `--target`에 그 스킬 폴더를 지정합니다. 두 경로 모두 절대 경로입니다.

## 확인과 갱신

새 대화에서 도구가 `madang`을 찾고 참고 문서를 여는지 확인하세요. 방 접근에는 여전히 등록이 필요하거나 소유자가 로컬 리드 키를 허용해야 합니다. 작업 콘솔의 격리 실행에는 개인 스킬이 빠질 수 있습니다.

위 표준 폴더의 수정하지 않은 복사본은 같은 앱 폴더의 Windows Host가 시작되거나 `install.mjs`가 같은 클라이언트를 업데이트할 때 갱신됩니다. 새 도구에 스킬을 추가하거나, 직접 고친 내용을 덮어쓰거나, 링크를 몰래 바꾸지 않습니다. 다른 위치의 복사본은 설치 명령을 다시 실행하되, 직접 고친 내용은 먼저 따로 보관하세요.

스킬 폴더가 링크나 정션이면 Windows 화면에 **폴더 연결**로 표시됩니다. **복사본으로 전환**은 링크를 깨끗한 복사본으로 바꾸고 원본은 그대로 둡니다. 앱 없이 전환하려면 다음을 실행하세요.

```sh
node install-skill.mjs --target "<absolute skills parent>" --client "<absolute client folder>" --replace-link
```
