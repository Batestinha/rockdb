# Temporary Keycloak MFA enrollment window

Release `1.0.0-precutover.7-mfa` changes only `auth.topomare.de` from the
active standalone `.6` release. Apex, `www`, legacy Gallery, all seven deferred
application hosts, and the unknown-host catch-all retain their `.6` behavior.

The auth host exposes only the two account consoles and the exact Keycloak
26.7.0 browser endpoints needed to authenticate, change a temporary password,
enroll TOTP, refresh the account-console token, and log out. The only realms are
`master` and `topomare`. Admin REST and console paths, registration, password
reset, action-token, userinfo, introspection, all unreviewed resource themes,
other HTTP methods, other realms, and every unlisted route return a local 404.
Request bodies, query strings, and Keycloak cookies pass unchanged on allowed
routes. Access logging remains disabled and all auth responses are `no-store`.

The pinned standard Caddy 2.10.2 build has no native rate-limit module, so this
release does not invent a plugin directive. The mandatory independent,
persistent systemd timer closes the window after 30 minutes. The `.7` candidate
is loaded into Caddy memory through its loopback admin endpoint while
`/etc/caddy/Caddyfile` stays at `.6`; a reboot therefore starts closed even
before the absolute deadline is processed. The root-owned expiry helper reloads
`.6` when hashes match; any missing, unreadable, corrupt, or unexpected
active/rollback file stops Caddy fail-closed.

## Validate and stage

Run from the repository root. Do not reload before the expiry timer is active.

```bash
TOPOMARE_MFA_RELEASE=ops/platform-runtime/gateway/releases/1.0.0-precutover.7-mfa

"${TOPOMARE_MFA_RELEASE}/scripts/validate.sh"
"${TOPOMARE_MFA_RELEASE}/scripts/test-runtime.sh"

test "$(sha256sum ops/platform-runtime/gateway/Caddyfile | cut -d ' ' -f 1)" = \
  3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be
sudo test "$(sha256sum /etc/caddy/Caddyfile | cut -d ' ' -f 1)" = \
  3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be
sudo test ! -e /etc/caddy/Caddyfile.before-topomare-mfa-1.0.0-precutover.7-mfa
sudo test ! -e /etc/caddy/Caddyfile.topomare-precutover.7-mfa.candidate

sudo install -o root -g root -m 0644 \
  /etc/caddy/Caddyfile \
  /etc/caddy/Caddyfile.before-topomare-mfa-1.0.0-precutover.7-mfa
sudo install -o root -g root -m 0644 \
  "${TOPOMARE_MFA_RELEASE}/Caddyfile" \
  /etc/caddy/Caddyfile.topomare-precutover.7-mfa.candidate
sudo caddy validate \
  --config /etc/caddy/Caddyfile.topomare-precutover.7-mfa.candidate \
  --adapter caddyfile
sudo test "$(sha256sum /etc/caddy/Caddyfile.topomare-precutover.7-mfa.candidate | cut -d ' ' -f 1)" = \
  2d26116720d688383c7d9905d311cb8e0f4168932b5c173ce6188e42ce435112

sudo install -d -o root -g root -m 0755 /usr/local/libexec/topomare
sudo install -o root -g root -m 0755 \
  "${TOPOMARE_MFA_RELEASE}/scripts/expire-window.sh" \
  /usr/local/libexec/topomare/expire-mfa-window-1.0.0-precutover.7-mfa
sudo test "$(sha256sum /usr/local/libexec/topomare/expire-mfa-window-1.0.0-precutover.7-mfa | cut -d ' ' -f 1)" = \
  ead79d8956378a28511e1777ff53e49f6147790f72ebc7c6c4b25141fd8ea4e6
sudo install -o root -g root -m 0755 \
  "${TOPOMARE_MFA_RELEASE}/scripts/arm-expiry.sh" \
  /usr/local/libexec/topomare/arm-mfa-window-expiry-1.0.0-precutover.7-mfa
sudo test "$(sha256sum /usr/local/libexec/topomare/arm-mfa-window-expiry-1.0.0-precutover.7-mfa | cut -d ' ' -f 1)" = \
  50d64fc4781062a488484a04d2fef5e03e62d2207406539085f4b25f2e49c8fa
sudo install -o root -g root -m 0755 \
  "${TOPOMARE_MFA_RELEASE}/scripts/open-window.sh" \
  /usr/local/libexec/topomare/open-mfa-window-1.0.0-precutover.7-mfa
sudo test "$(sha256sum /usr/local/libexec/topomare/open-mfa-window-1.0.0-precutover.7-mfa | cut -d ' ' -f 1)" = \
  bbb8fd5c3c78b68546934cee213ace7ce02ea93bffe3cfec3b13240087ee4722
sudo install -o root -g root -m 0644 \
  "${TOPOMARE_MFA_RELEASE}/systemd/topomare-mfa-window-expiry.service" \
  /etc/systemd/system/topomare-mfa-window-expiry.service
sudo test "$(sha256sum /etc/systemd/system/topomare-mfa-window-expiry.service | cut -d ' ' -f 1)" = \
  11906eb7ca7365b74dd68c120d541a1d2e764c8cd3e2094a402c807ed9282fa1
sudo install -o root -g root -m 0644 \
  "${TOPOMARE_MFA_RELEASE}/systemd/topomare-mfa-window-fail-closed.service" \
  /etc/systemd/system/topomare-mfa-window-fail-closed.service
sudo test "$(sha256sum /etc/systemd/system/topomare-mfa-window-fail-closed.service | cut -d ' ' -f 1)" = \
  88868754ef6748a4fb7756f80edf1260432d68363d321ecb6a2bbe0882eccf01

curl --fail --silent --show-error --output /dev/null \
  http://127.0.0.1:58080/realms/master/account/
curl --fail --silent --show-error --output /dev/null \
  http://127.0.0.1:58080/realms/topomare/account/
```

## Arm expiry, then open

The ordering here is a release gate: install, enable, and verify the persistent
absolute-deadline timer first, then load the candidate into memory. The reviewed
`.6` Caddyfile remains the boot configuration on disk throughout the window.

```bash
sudo /usr/local/libexec/topomare/arm-mfa-window-expiry-1.0.0-precutover.7-mfa
sudo systemctl is-enabled --quiet topomare-mfa-window-expiry.timer
sudo systemctl is-active --quiet topomare-mfa-window-expiry.timer
sudo systemctl show topomare-mfa-window-expiry.timer \
  --property=ActiveState --property=NextElapseUSecRealtime

sudo /usr/local/libexec/topomare/open-mfa-window-1.0.0-precutover.7-mfa
sudo test "$(sha256sum /etc/caddy/Caddyfile | cut -d ' ' -f 1)" = \
  3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be
ops/platform-runtime/gateway/releases/1.0.0-precutover.7-mfa/scripts/smoke-mfa-window.sh
```

If reload or smoke fails, immediately run the expiry helper. Do not stop the
timer first.

```bash
sudo /usr/local/libexec/topomare/expire-mfa-window-1.0.0-precutover.7-mfa
```

## Enroll the two accounts

Use separate private browser windows so the realm sessions cannot be confused:

- permanent platform administrator:
  `https://auth.topomare.de/realms/master/account/`
- Topomare owner:
  `https://auth.topomare.de/realms/topomare/account/`

Complete both required actions for each account: replace the temporary password
and enroll TOTP. Do not browse to `/admin`; it is deliberately unavailable in
this window. Confirm the account console loads after the second required action.

## Close now or revert

Close immediately after both enrollments; the same command is the exact revert
to `.6`. Verify the active hash before disarming the still-independent timer.

```bash
sudo /usr/local/libexec/topomare/expire-mfa-window-1.0.0-precutover.7-mfa
sudo test "$(sha256sum /etc/caddy/Caddyfile | cut -d ' ' -f 1)" = \
  3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be
sudo systemctl disable --now topomare-mfa-window-expiry.timer
ops/platform-runtime/gateway/scripts/smoke-interim.sh
```

Do not remove the `.6` rollback, candidate evidence, installed expiry helper,
or systemd journal until the cutover receipt records their hashes and outcomes.
