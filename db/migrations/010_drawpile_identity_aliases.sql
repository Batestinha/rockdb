BEGIN;

CREATE FUNCTION iam.has_effective_global_permission(
  target_user_id uuid,
  target_application_key text,
  target_permission_key text
)
RETURNS boolean
LANGUAGE sql
AS $$
  WITH effective_principals AS (
    SELECT target_user_id AS id
    UNION
    SELECT membership.group_id
    FROM iam.group_memberships AS membership
    WHERE membership.user_id = target_user_id
  ), effects AS (
    SELECT grant_row.effect
    FROM iam.role_grants AS grant_row
    JOIN effective_principals AS principal ON principal.id = grant_row.principal_id
    JOIN iam.roles AS role_row ON role_row.id = grant_row.role_id
    JOIN iam.role_permissions AS permission_row ON permission_row.role_id = role_row.id
    WHERE role_row.application_key = target_application_key
      AND permission_row.permission_key = target_permission_key
      AND grant_row.resource_type IS NULL
      AND (grant_row.expires_at IS NULL OR grant_row.expires_at > clock_timestamp())
    UNION ALL
    SELECT override_row.effect
    FROM iam.permission_overrides AS override_row
    JOIN effective_principals AS principal ON principal.id = override_row.principal_id
    WHERE override_row.application_key = target_application_key
      AND override_row.permission_key = target_permission_key
      AND override_row.resource_type IS NULL
      AND (override_row.expires_at IS NULL OR override_row.expires_at > clock_timestamp())
  )
  SELECT coalesce((
    SELECT user_row.status = 'ACTIVE'
           AND application.enabled
           AND coalesce(bool_or(effects.effect = 'ALLOW'), false)
           AND NOT coalesce(bool_or(effects.effect = 'DENY'), false)
    FROM iam.users AS user_row
    CROSS JOIN iam.applications AS application
    LEFT JOIN effects ON true
    WHERE user_row.id = target_user_id
      AND application.key = target_application_key
    GROUP BY user_row.status, application.enabled
  ), false);
$$;

CREATE SEQUENCE rockdev.drawpile_identity_alias_sequence AS bigint
  START WITH 1
  INCREMENT BY 1
  NO CYCLE;

CREATE TABLE rockdev.drawpile_identity_aliases (
  user_id uuid PRIMARY KEY REFERENCES iam.users(id) ON DELETE RESTRICT,
  alias text NOT NULL CHECK (
    alias ~ '^[a-z0-9_-]{22}$' AND alias = lower(alias)
  ),
  alias_casefolded text GENERATED ALWAYS AS (lower(alias)) STORED,
  provisioned_by_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  provisioning_audit_event_id bigint NOT NULL UNIQUE
    REFERENCES audit.events(id) ON DELETE RESTRICT,
  provisioned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (alias_casefolded)
);

CREATE FUNCTION rockdev.validate_drawpile_identity_alias_audit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM audit.events AS event
    WHERE event.id = NEW.provisioning_audit_event_id
      AND event.actor_user_id = NEW.provisioned_by_user_id
      AND event.action = 'drawpile.identity.provisioned'
      AND event.target_type = 'drawpile.identity'
      AND event.target_id = NEW.user_id::text
      AND event.detail ->> 'alias' = NEW.alias
      AND event.detail ->> 'method' = 'SEQUENCE_V1'
      AND iam.has_effective_global_permission(
        NEW.provisioned_by_user_id,
        'rockdev',
        'rockdev.admin'
      )
  ) THEN
    RAISE EXCEPTION 'Drawpile identity alias lacks its exact provisioning audit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_drawpile_identity_alias_requires_audit
BEFORE INSERT ON rockdev.drawpile_identity_aliases
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_drawpile_identity_alias_audit();

CREATE FUNCTION rockdev.reject_drawpile_identity_alias_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Drawpile identity aliases are immutable; provision a new Topomare user identity explicitly';
END;
$$;

CREATE TRIGGER rockdev_drawpile_identity_aliases_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawpile_identity_aliases
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_drawpile_identity_alias_mutation();

CREATE TRIGGER rockdev_drawpile_identity_aliases_reject_truncate
BEFORE TRUNCATE ON rockdev.drawpile_identity_aliases
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_drawpile_identity_alias_mutation();

CREATE FUNCTION rockdev.provision_drawpile_identity_alias(
  target_user_id uuid,
  provisioner_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  resolved_alias text;
  candidate_alias text;
  provisioner_active boolean;
  rockdev_enabled boolean;
  admin_allowed boolean;
  admin_denied boolean;
  provisioning_event_id bigint;
BEGIN
  WITH effective_principals AS (
    SELECT provisioner_user_id AS id
    UNION
    SELECT membership.group_id
    FROM iam.group_memberships AS membership
    WHERE membership.user_id = provisioner_user_id
  ), effects AS (
    SELECT grant_row.effect
    FROM iam.role_grants AS grant_row
    JOIN effective_principals AS principal ON principal.id = grant_row.principal_id
    JOIN iam.roles AS role_row ON role_row.id = grant_row.role_id
    JOIN iam.role_permissions AS permission_row ON permission_row.role_id = role_row.id
    WHERE role_row.application_key = 'rockdev'
      AND permission_row.permission_key = 'rockdev.admin'
      AND grant_row.resource_type IS NULL
      AND (grant_row.expires_at IS NULL OR grant_row.expires_at > clock_timestamp())
    UNION ALL
    SELECT override_row.effect
    FROM iam.permission_overrides AS override_row
    JOIN effective_principals AS principal ON principal.id = override_row.principal_id
    WHERE override_row.application_key = 'rockdev'
      AND override_row.permission_key = 'rockdev.admin'
      AND override_row.resource_type IS NULL
      AND (override_row.expires_at IS NULL OR override_row.expires_at > clock_timestamp())
  )
  SELECT user_row.status = 'ACTIVE', application.enabled,
         coalesce(bool_or(effects.effect = 'ALLOW'), false),
         coalesce(bool_or(effects.effect = 'DENY'), false)
  INTO provisioner_active, rockdev_enabled, admin_allowed, admin_denied
  FROM iam.users AS user_row
  CROSS JOIN iam.applications AS application
  LEFT JOIN effects ON true
  WHERE user_row.id = provisioner_user_id
    AND application.key = 'rockdev'
  GROUP BY user_row.status, application.enabled;

  IF provisioner_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Drawpile identity provisioner must be an active Topomare user';
  END IF;
  IF rockdev_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Rockdev must be enabled before provisioning Drawpile identities';
  END IF;
  IF admin_denied OR NOT admin_allowed THEN
    RAISE EXCEPTION 'Drawpile identity provisioner lacks effective rockdev.admin permission';
  END IF;

  SELECT aliases.alias
  INTO resolved_alias
  FROM rockdev.drawpile_identity_aliases AS aliases
  WHERE aliases.user_id = target_user_id;

  IF resolved_alias IS NOT NULL THEN
    RETURN resolved_alias;
  END IF;

  LOOP
    candidate_alias := 'tm_' || lpad(
      to_hex(nextval('rockdev.drawpile_identity_alias_sequence')),
      19,
      '0'
    );

    BEGIN
      INSERT INTO audit.events (
        actor_user_id,
        action,
        target_type,
        target_id,
        detail
      ) VALUES (
        provisioner_user_id,
        'drawpile.identity.provisioned',
        'drawpile.identity',
        target_user_id::text,
        jsonb_build_object('alias', candidate_alias, 'method', 'SEQUENCE_V1')
      )
      RETURNING id INTO provisioning_event_id;

      INSERT INTO rockdev.drawpile_identity_aliases (
        user_id,
        alias,
        provisioned_by_user_id,
        provisioning_audit_event_id
      ) VALUES (
        target_user_id,
        candidate_alias,
        provisioner_user_id,
        provisioning_event_id
      )
      RETURNING alias INTO resolved_alias;
    EXCEPTION WHEN unique_violation THEN
      resolved_alias := NULL;
    END;

    IF resolved_alias IS NOT NULL THEN
      RETURN resolved_alias;
    END IF;

    SELECT aliases.alias
    INTO resolved_alias
    FROM rockdev.drawpile_identity_aliases AS aliases
    WHERE aliases.user_id = target_user_id;

    IF resolved_alias IS NOT NULL THEN
      RETURN resolved_alias;
    END IF;
  END LOOP;
END;
$$;

COMMIT;
