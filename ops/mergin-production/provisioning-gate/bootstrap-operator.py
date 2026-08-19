#!/usr/bin/env python3

import os
import re
import stat
from pathlib import Path

from sqlalchemy import func, or_

from application import application
from mergin.app import db
from mergin.auth.models import User, UserProfile


PASSWORD_PATH = Path("/run/secrets/mergin-operator-password")


def required_environment(name: str) -> str:
    value = os.environ.get(name)
    if value is None or not value or value != value.strip():
        raise RuntimeError("operator bootstrap identity is unavailable")
    return value


username = required_environment("MERGIN_GATE_OPERATOR_LOGIN")
email = required_environment("MERGIN_GATE_OPERATOR_EMAIL")
if (
    re.fullmatch(r"gate-operator-[a-z0-9]{8}", username) is None
    or email != f"{username}@example.com"
):
    raise RuntimeError("operator bootstrap identity is invalid")

password_metadata = PASSWORD_PATH.lstat()
if not stat.S_ISREG(password_metadata.st_mode) or stat.S_IMODE(password_metadata.st_mode) != 0o600:
    raise RuntimeError("operator bootstrap credential identity is invalid")
password_bytes = PASSWORD_PATH.read_bytes()
if (
    not password_bytes.endswith(b"\n")
    or b"\n" in password_bytes[:-1]
    or b"\r" in password_bytes
):
    raise RuntimeError("operator bootstrap credential format is invalid")
password = password_bytes[:-1].decode("ascii")
if re.fullmatch(r"[0-9a-f]{64}", password) is None:
    raise RuntimeError("operator bootstrap credential format is invalid")

with application.app_context():
    # This is the pinned 2025.7.3 auth.commands user-create transaction, with
    # the password sourced from the mounted file instead of a Click argument.
    collision_count = User.query.filter(
        or_(
            func.lower(User.username) == username,
            func.lower(User.email) == email,
        )
    ).count()
    if collision_count != 0:
        raise RuntimeError("operator bootstrap identity already exists")
    operator = User(
        username=username,
        passwd=password,
        is_admin=True,
        email=email,
    )
    password = None
    password_bytes = b""
    operator.profile = UserProfile()
    operator.active = True
    db.session.add(operator)
    db.session.commit()
    if (
        operator.id is None
        or operator.username != username
        or operator.email != email
        or not operator.active
        or not operator.is_admin
    ):
        raise RuntimeError("operator bootstrap did not persist the exact identity")

print("Disposable CE operator created from the mounted credential file.")
