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
