// Activity is opt-in. Its listener must remain on the selected private network.
export function activityEnabled(environment) {
  const directory = environment.get("TOPOMARE_ACTIVITY_PROVIDER_DIRECTORY");
  const network = environment.get("TOPOMARE_ACTIVITY_NETWORK");
  if (Boolean(directory) !== Boolean(network))
    throw new Error("activity_configuration_incomplete");
  if (
    directory &&
    (!directory.startsWith("/") ||
      directory.includes("..") ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/u.test(network))
  )
    throw new Error("activity_configuration_invalid");
  return Boolean(directory);
}
export function validateActivityBoundary(
  model,
  environment,
  serviceName,
  alias,
) {
  const enabled = activityEnabled(environment);
  const network = model.networks?.activity;
  if (
    enabled
      ? !network?.external ||
        network.name !== environment.get("TOPOMARE_ACTIVITY_NETWORK")
      : network !== undefined
  )
    throw new Error("activity_network_invalid");
  for (const [name, service] of Object.entries(model.services)) {
    const selected = enabled && name === serviceName;
    const mount = (service.volumes ?? []).filter(
      (v) => v.target === "/run/topomare-activity",
    );
    const attached = Array.isArray(service.networks)
      ? service.networks.includes("activity")
      : Object.hasOwn(service.networks ?? {}, "activity");
    const configured =
      service.environment?.TOPOMARE_ACTIVITY_PROVIDER_CONFIG_FILE;
    if (
      selected
        ? configured !== "/run/topomare-activity/provider.json" ||
          mount.length !== 1 ||
          mount[0].type !== "bind" ||
          mount[0].source !==
            environment.get("TOPOMARE_ACTIVITY_PROVIDER_DIRECTORY") ||
          mount[0].read_only !== true ||
          mount[0].bind?.create_host_path === true ||
          !attached ||
          !service.networks.activity?.aliases?.includes(alias)
        : configured !== undefined || mount.length > 0 || attached
    )
      throw new Error("activity_provider_boundary_invalid");
    if ((service.ports ?? []).some((p) => Number(p.target) === 4115))
      throw new Error("activity_public_port_forbidden");
  }
}
