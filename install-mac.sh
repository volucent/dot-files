#!/usr/bin/env bash
set -euo pipefail

DOTFILES="$(cd "$(dirname "$0")" && pwd)"
MATT_POCOCK_SKILLS="../../mattpocock/skills"
MATT_POCOCK_ENGINEERING_SKILLS="$DOTFILES/$MATT_POCOCK_SKILLS/skills/engineering"

source "$DOTFILES/install-link.sh"

link_matt_pocock_engineering_skills() {
  if [ ! -d "$MATT_POCOCK_ENGINEERING_SKILLS" ]; then
    echo "Skipping Matt Pocock engineering skills: $MATT_POCOCK_ENGINEERING_SKILLS not found"
    return
  fi

  for skill_dir in "$MATT_POCOCK_ENGINEERING_SKILLS"/*; do
    [ -d "$skill_dir" ] || continue
    [ -f "$skill_dir/SKILL.md" ] || continue

    local skill
    local rel_skill
    skill="$(basename "$skill_dir")"
    rel_skill="$MATT_POCOCK_SKILLS/skills/engineering/$skill"

    link "$rel_skill" ~/.claude/skills/$skill
    link "$rel_skill" ~/.agents/skills/$skill
  done

  # Engineering skills call these productivity skills (/grilling, /grill-me)
  for skill in grilling grill-me; do
    if [ -f "$DOTFILES/$MATT_POCOCK_SKILLS/skills/productivity/$skill/SKILL.md" ]; then
      link "$MATT_POCOCK_SKILLS/skills/productivity/$skill" ~/.claude/skills/$skill
      link "$MATT_POCOCK_SKILLS/skills/productivity/$skill" ~/.agents/skills/$skill
    fi
  done
}

echo "Installing dotfiles (macOS)..."

# Fonts (macOS auto-discovers fonts in ~/Library/Fonts; no fc-cache needed)
echo "Installing fonts..."
mkdir -p ~/Library/Fonts
cp "$DOTFILES"/fonts/intel-one-mono/*.ttf ~/Library/Fonts/
cp "$DOTFILES"/fonts/atkinson-hyperlegible-next/*.ttf ~/Library/Fonts/

# Ghostty (uses XDG path on macOS too)
link ghostty/config ~/.config/ghostty/config

# Zed
link zed/settings.json ~/.config/zed/settings.json
link zed/keymap.json ~/.config/zed/keymap.json
link zed/tasks.json ~/.config/zed/tasks.json
link zed/themes/umber.json ~/.config/zed/themes/umber.json

install_agent_memory

# opencode (UI settings + theme; opencode.jsonc stays local)
link opencode/quiet-hive ~/.config/opencode/quiet-hive
link opencode/cli.json ~/.config/opencode/cli.json
link opencode/themes/slate.json ~/.config/opencode/themes/slate.json
link opencode/plugins/workbench ~/.config/opencode/plugins/workbench
link opencode/commands/allow-suggest.md ~/.config/opencode/commands/allow-suggest.md
link opencode/commands/design.md ~/.config/opencode/commands/design.md
link opencode/skills/claude-design ~/.config/opencode/skills/claude-design
link opencode/scripts/allow-suggest.py ~/.config/opencode/scripts/allow-suggest.py

# Hammerspoon (files only, so ~/.hammerspoon/keycounts.json stays out of the repo)
link hammerspoon/init.lua ~/.hammerspoon/init.lua
link hammerspoon/keycount.lua ~/.hammerspoon/keycount.lua
link hammerspoon/opencode.lua ~/.hammerspoon/opencode.lua
link hammerspoon/hive.lua ~/.hammerspoon/hive.lua
link hammerspoon/opencode-keys.lua ~/.hammerspoon/opencode-keys.lua

# Zsh (work config; source from your personal ~/.zshrc)
link .zshrc-trend-mac ~/.zshrc-trend

# Git: global hooks (commit-msg strips AI attribution; others pass through to each repo's own hooks)
link git/hooks ~/.config/git/hooks
git config --global core.hooksPath ~/.config/git/hooks

# Claude Code
link claude/settings.json ~/.claude/settings.json
link claude/CLAUDE.md ~/.claude/CLAUDE.md
link claude/statusline-command.sh ~/.claude/statusline-command.sh
link claude/notify-input.sh ~/.claude/notify-input.sh
link claude/session-name.sh ~/.claude/session-name.sh
link claude/chat-name.sh ~/.claude/chat-name.sh
link claude/lint-on-commit.sh ~/.claude/lint-on-commit.sh
link claude/skills/create-mr.md ~/.claude/skills/create-mr.md
link claude/skills/new-task.md ~/.claude/skills/new-task.md
mkdir -p ~/.claude/skills/caveman
link claude/skills/caveman/SKILL.md ~/.claude/skills/caveman/SKILL.md
mkdir -p ~/.claude/skills/handoff
link claude/skills/handoff/SKILL.md ~/.claude/skills/handoff/SKILL.md
mkdir -p ~/.claude/skills/write-a-skill
link claude/skills/write-a-skill/SKILL.md ~/.claude/skills/write-a-skill/SKILL.md
mkdir -p ~/.claude/skills/review-sub
link claude/skills/review-sub/SKILL.md ~/.claude/skills/review-sub/SKILL.md

# Orchestrator (one chat, many tickets; see claude/orchestrator/README.md). Only the scripts
# are linked, so ~/.claude/orchestrator stays a real folder and its queue never lands here.
link claude/orchestrator/bin/orch ~/.claude/orchestrator/bin/orch
link claude/orchestrator/hooks/worker-guard.sh ~/.claude/orchestrator/hooks/worker-guard.sh
link claude/output-styles/orchestrator.md ~/.claude/output-styles/orchestrator.md
mkdir -p ~/.claude/skills/ticket-worker
link claude/skills/ticket-worker/SKILL.md ~/.claude/skills/ticket-worker/SKILL.md
link skills/quiz ~/.claude/skills/quiz
link skills/quiz ~/.agents/skills/quiz
link skills/review-chain ~/.claude/skills/review-chain
link skills/review-chain ~/.agents/skills/review-chain
link skills/weekly-report ~/.claude/skills/weekly-report
link skills/weekly-report ~/.agents/skills/weekly-report
link skills/marathon ~/.claude/skills/marathon
link skills/marathon ~/.agents/skills/marathon
link opencode/commands/marathon.md ~/.config/opencode/commands/marathon.md

# Other agents (~/.agents)
if [ ! -d "$MATT_POCOCK_ENGINEERING_SKILLS/grill-with-docs" ]; then
  link skills/grill-with-docs ~/.claude/skills/grill-with-docs
  link skills/grill-with-docs ~/.agents/skills/grill-with-docs
fi

# Matt Pocock engineering skills (shared between Claude and agent roots)
link_matt_pocock_engineering_skills

# LLM modes (shared between Claude and ~/.agents)
for mode in drive plan build review; do
  link "skills/$mode/SKILL.md" ~/.claude/skills/$mode.md
  link "skills/$mode" ~/.agents/skills/$mode
done

# Work tool skills (secrets come from `pass`; shared between Claude and ~/.agents)
for skill in check-graylog check-qa-staging-db staging-graphql fp-qa-staging-login fp-prod-login check-slack; do
  link "skills/$skill" ~/.claude/skills/$skill
  link "skills/$skill" ~/.agents/skills/$skill
done

echo "Done."
