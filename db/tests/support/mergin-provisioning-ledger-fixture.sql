CREATE FUNCTION pg_temp.prepare_mergin_provisioning_ledger_fixture(
  target_provider_namespace text,
  target_manifest jsonb,
  target_workspace_name text,
  target_mergin_origin text,
  target_retirement_only boolean,
  target_actor_user_id uuid,
  target_operations jsonb
)
RETURNS TABLE(run_id bigint, operation_ids jsonb)
LANGUAGE plpgsql
AS $fixture$
DECLARE
  operation_entry jsonb;
  operation_id bigint;
BEGIN
  IF jsonb_typeof(target_operations) <> 'array' THEN
    RAISE EXCEPTION 'test Mergin provisioning operations must be an array';
  END IF;

  run_id := rockdev.begin_mergin_provisioning_run(
    target_provider_namespace,
    target_manifest,
    target_workspace_name,
    target_mergin_origin,
    jsonb_array_length(target_operations),
    target_retirement_only,
    target_actor_user_id
  );
  operation_ids := '{}'::jsonb;

  FOR operation_entry IN
    SELECT value
    FROM jsonb_array_elements(target_operations) AS operations(value)
  LOOP
    operation_id := rockdev.plan_mergin_provisioning_operation(
      run_id,
      operation_entry ->> 'operationKey',
      operation_entry ->> 'operationType',
      operation_entry -> 'intent',
      target_actor_user_id
    );
    operation_ids := operation_ids || jsonb_build_object(
      operation_entry ->> 'operationKey', operation_id
    );
  END LOOP;

  PERFORM rockdev.seal_mergin_provisioning_run(run_id, target_actor_user_id);
  FOR operation_entry IN
    SELECT value
    FROM jsonb_array_elements(target_operations) AS operations(value)
  LOOP
    PERFORM rockdev.verify_mergin_provisioning_operation(
      (operation_ids ->> (operation_entry ->> 'operationKey'))::bigint,
      operation_entry ->> 'outcome',
      operation_entry -> 'evidence',
      target_actor_user_id
    );
  END LOOP;
  PERFORM rockdev.verify_mergin_provisioning_run(run_id, target_actor_user_id);
  RETURN NEXT;
END;
$fixture$;
