#!/usr/bin/env bash
set -euo pipefail

export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

supports_offline_bundle() {
    [[ -r /etc/os-release ]] || return 1
    . /etc/os-release
    [[ ${ID:-} == ubuntu && ${VERSION_ID:-} == 22.04 ]] &&
        command -v apt-get >/dev/null && [[ $(dpkg --print-architecture) == amd64 ]]
}

missing_packages() {
    packages=()
    if ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' >/dev/null 2>&1; then packages+=(python3); fi
    if ! command -v ssh >/dev/null || ! command -v sftp >/dev/null; then packages+=(openssh-client); fi
    if ! command -v sshd >/dev/null; then packages+=(openssh-server); fi
    if ! command -v setfacl >/dev/null && ! ldconfig -p 2>/dev/null | grep 'libacl\.so\.1' >/dev/null; then packages+=(acl); fi
    if ! command -v pkill >/dev/null; then packages+=(procps); fi
    for binary in useradd usermod groupadd gpasswd chpasswd; do
        if ! command -v "$binary" >/dev/null; then packages+=(passwd); break; fi
    done
    if [[ $(cat /proc/1/comm 2>/dev/null) == systemd ]]; then
        if ! command -v systemctl >/dev/null; then packages+=(systemd); fi
    elif ! command -v supervisord >/dev/null || ! command -v supervisorctl >/dev/null; then
        packages+=(supervisor)
    fi
}

if [[ ${1:-} == --probe ]]; then
    if supports_offline_bundle; then
        missing_packages
        if ((${#packages[@]})); then printf 'WORKBENCH_OFFLINE_NEEDED\n'; fi
    fi
    exit 0
fi

if [[ $(id -u) != 0 ]]; then
    echo 'Run as root: sudo bash install-offline-linux.sh' >&2
    exit 1
fi

if ! supports_offline_bundle; then
    echo 'This package requires Ubuntu 22.04 amd64.' >&2
    exit 1
fi

missing_packages
if ((${#packages[@]} == 0)); then
    echo 'Server dependencies are ready.'
    exit 0
fi

if (($# == 1)); then
    bundle=$1
else
    project=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
    bundle="$project/src/offline/ubuntu-22.04-amd64"
fi
echo '[1/3] Verifying the offline APT archive...'
(cd -- "$bundle" && sha256sum --check --strict SHA256SUMS)

stage=$(mktemp -d /var/tmp/teamagent-offline.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
chmod 0755 "$stage"
mkdir -p "$stage/repo" "$stage/lists/partial" "$stage/archives/partial"
tar --no-same-owner --no-same-permissions -xzf "$bundle/apt-packages.tar.gz" -C "$stage/repo"
chmod -R a+rX "$stage/repo"
printf 'deb [trusted=yes] file:%s/repo ./\n' "$stage" > "$stage/sources.list"

# Keep package lists and caches separate from the host's APT configuration.
apt_options=(
    -o "Dir::Etc::sourcelist=$stage/sources.list"
    -o 'Dir::Etc::sourceparts=-'
    -o "Dir::State::lists=$stage/lists"
    -o "Dir::Cache::archives=$stage/archives"
    -o 'Dir::Cache::pkgcache='
    -o 'Dir::Cache::srcpkgcache='
    -o 'Acquire::Languages=none'
    -o 'APT::Update::Error-Mode=any'
    -o 'DPkg::Lock::Timeout=120'
)

echo '[2/3] Loading the local package index...'
apt-get "${apt_options[@]}" update

echo '[3/3] Installing Team Agent server dependencies...'
DEBIAN_FRONTEND=noninteractive apt-get "${apt_options[@]}" --yes --no-remove --no-install-recommends install "${packages[@]}"

missing_packages
if ((${#packages[@]})); then
    echo "Server dependencies are still missing: ${packages[*]}" >&2
    exit 1
fi
echo 'Offline dependency installation complete. Continue central-node provisioning from the Workbench admin app.'
