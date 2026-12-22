#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || -z ${1:-} ]]; then
  echo '::error::usage: bash scripts/create-draft-release.sh <asset-path>' >&2
  exit 1
fi
asset=$1

for var in GH_TOKEN VERSION REPO SHA RUN_ID SERVER_URL MARSDAWN_VERSION GITHUB_OUTPUT; do
  if [[ -z ${!var:-} ]]; then
    echo "::error::$var is required" >&2
    exit 1
  fi
done

tag="v$VERSION"
notes_file=$(mktemp)
trap 'rm -f "$notes_file"' EXIT
{
  printf '%s\n' "Built by [this run]($SERVER_URL/$REPO/actions/runs/$RUN_ID) from commit \`$SHA\`."
  printf '\n'
  printf '%s\n' "Smoke-tested against marsdawn $MARSDAWN_VERSION from the tap."
  if [[ -n ${NOTES:-} ]]; then
    printf '\n'
    printf '%s\n' "$NOTES"
  fi
} > "$notes_file"

if ! created=$(gh api -X POST "repos/$REPO/releases" \
  -f tag_name="$tag" -f target_commitish="$SHA" -f name="$tag" \
  -F body=@"$notes_file" -F draft=true -F prerelease=false \
  --jq '"\(.id) \(.draft) \(.tag_name)"'); then
  echo "::error::failed to create draft $tag" >&2
  exit 1
fi
read -r id draft response_tag <<< "$created"
if [[ ! $id =~ ^[0-9]+$ || $draft != true || $response_tag != "$tag" ||
  $created != "$id $draft $response_tag" ]]; then
  LC_ALL=C printf '::error::expected a numeric id, draft=true and tag %s from the create response, got %q\n' "$tag" "$created" >&2
  exit 1
fi

if ! curl -sS --fail-with-body -X POST \
  -H "Authorization: Bearer $GH_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @"$asset" \
  "https://uploads.github.com/repos/$REPO/releases/$id/assets?name=$(basename "$asset")" \
  -o /dev/null; then
  echo "::error::draft with id=$id was created but the asset upload failed. Delete it with gh api -X DELETE repos/$REPO/releases/$id" >&2
  exit 1
fi

if ! listed=$(gh api "repos/$REPO/releases" --paginate --jq ".[] | select(.tag_name==\"$tag\") | .id"); then
  echo "::error::draft with id=$id was created but checking the release list failed. Delete it with gh api -X DELETE repos/$REPO/releases/$id, then rerun" >&2
  exit 1
fi
found=false
other_ids=
while IFS= read -r listed_id; do
  if [[ $listed_id == "$id" ]]; then
    found=true
  elif [[ -n $listed_id ]]; then
    other_ids="${other_ids:+$other_ids, }$listed_id"
  fi
done <<< "$listed"

if [[ -n $other_ids ]]; then
  echo "::error::the release list shows conflicting ids for $tag ($other_ids), expected draft id=$id from the create response. Delete the stale one(s) and this draft (gh api -X DELETE repos/$REPO/releases/<id>), then rerun" >&2
  exit 1
fi
if [[ $found == true ]]; then
  echo "ok - the release list shows draft id=$id for $tag"
else
  echo "ok - draft $tag has id=$id, but the release list doesn't show it yet (known GitHub lag); continuing by id"
fi

echo "id=$id" >> "$GITHUB_OUTPUT"
echo "ok - draft $tag created, release id=$id"
