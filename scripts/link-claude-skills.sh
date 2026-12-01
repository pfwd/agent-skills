#!/usr/bin/env bash
# Links every agent skill a project can see into .claude/skills, where Claude
# Code finds them. Meant for a SessionStart hook (see this repo's README); safe
# to run by hand at any time. Expects this repo at <project>/.agents/shared.
#
# Sources, lowest precedence first:
#   1. .agents/shared/skills/<name>      public, generic skills (this repo, as a submodule) -> <name>
#   2. .agents/skills/<name>             the project's own skills                            -> <name>
#   3. <repo>/.agents/skills/<name>      each submodule's own skills                         -> <repo>-<name>
# A project skill replaces a shared one of the same name (with a warning).
# A repo skill already named "<repo>-..." keeps its name.
#
# .claude/skills holds only the symlinks this script makes (it's gitignored).
# Stdout is shown to the agent at session start, so the script stays silent
# unless something needs attention.
set -uo pipefail

root="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)}"
target="$root/.claude/skills"
mkdir -p "$target"

declare -A link_to=()   # link name -> source dir, relative to the project root
declare -A origin=()    # link name -> where it came from, for warnings
warnings=()

add() { # add <link name> <source dir relative to root> <origin label>
    local name="$1" src="$2" from="$3"
    if [[ ! -f "$root/$src/SKILL.md" ]]; then
        return
    fi
    if [[ -n "${link_to[$name]:-}" ]]; then
        warnings+=("skill '$name' from $from replaces the one from ${origin[$name]}")
    fi
    link_to[$name]="$src"
    origin[$name]="$from"
}

for dir in "$root"/.agents/shared/skills/*/; do
    [[ -d "$dir" ]] && add "$(basename "$dir")" ".agents/shared/skills/$(basename "$dir")" "the shared skills"
done
for dir in "$root"/.agents/skills/*/; do
    [[ -d "$dir" ]] && add "$(basename "$dir")" ".agents/skills/$(basename "$dir")" "this project"
done
while read -r _ path; do
    repo="$(basename "$path")"
    for dir in "$root/$path"/.agents/skills/*/; do
        [[ -d "$dir" ]] || continue
        skill="$(basename "$dir")"
        name="$skill"
        [[ "$skill" == "$repo-"* ]] || name="$repo-$skill"
        add "$name" "$path/.agents/skills/$skill" "$repo"
    done
done < <(git -C "$root" config --file .gitmodules --get-regexp '^submodule\..*\.path$' 2>/dev/null)

# Drop links this script made earlier that no longer have a source.
for link in "$target"/*; do
    [[ -L "$link" ]] || continue
    if [[ -z "${link_to[$(basename "$link")]:-}" ]]; then
        rm -f "$link"
    fi
done

for name in "${!link_to[@]}"; do
    link="$target/$name"
    if [[ -e "$link" && ! -L "$link" ]]; then
        warnings+=(".claude/skills/$name is a real folder, not a link; left alone (move it to .agents/skills)")
        continue
    fi
    ln -sfn "../../${link_to[$name]}" "$link"
done

if ((${#warnings[@]})); then
    echo "Skill linking (.agents/link-claude-skills.sh):"
    printf '  - %s\n' "${warnings[@]}"
fi
exit 0
