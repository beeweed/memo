export function VersionBadge({ className }: { className?: string }) {
  return (
    <span
      className={className ? `version-badge ${className}` : "version-badge"}
      title={`Mythopus v${__MYTHOPUS_VERSION__}`}
    >
      v{__MYTHOPUS_VERSION__}
    </span>
  );
}
