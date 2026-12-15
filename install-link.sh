# Shared by both installers. Keep backups outside auto-discovered skill folders.
link() {
  local src="$DOTFILES/$1" dst="$2" backup
  if [ ! -e "$src" ]; then
    echo "Missing link source: $src" >&2
    return 1
  fi

  mkdir -p "$(dirname "$dst")"
  if [ -L "$dst" ]; then
    rm "$dst"
  elif [ -e "$dst" ]; then
    mkdir -p "$HOME/.dotfiles-backups"
    backup="$(mktemp -d "$HOME/.dotfiles-backups/XXXXXXXX")"
    echo "  backup $dst -> $backup/"
    mv "$dst" "$backup/"
  fi

  ln -s "$src" "$dst"
  echo "  $dst -> $src"
}

install_agent_memory() {
  link agents/people.md ~/.agents/people.md

  # Seed fresh installs only: OpenCode settings and permissions stay local.
  local dir="$HOME/.config/opencode" config
  for config in "$dir/opencode.jsonc" "$dir/opencode.json"; do
    if [ -e "$config" ] || [ -L "$config" ]; then
      if ! grep -Fq '~/.agents/people.md' "$config"; then
        echo "Add \"~/.agents/people.md\" to the instructions array in $config"
      fi
      return
    fi
  done
  mkdir -p "$dir"
  cp "$DOTFILES/opencode/opencode.example.jsonc" "$dir/opencode.jsonc"
}
