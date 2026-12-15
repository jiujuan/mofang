CREATE TRIGGER `lock_published_version` BEFORE UPDATE ON `agent_versions`
BEGIN
  SELECT RAISE(ABORT, 'immutable agent version');
END;
--> statement-breakpoint
CREATE TRIGGER `lock_published_version_delete` BEFORE DELETE ON `agent_versions`
BEGIN
  SELECT RAISE(ABORT, 'immutable agent version');
END;
--> statement-breakpoint
CREATE TRIGGER `lock_catalog_version` BEFORE UPDATE ON `catalog_versions`
BEGIN
  SELECT RAISE(ABORT, 'immutable catalog version');
END;
--> statement-breakpoint
CREATE TRIGGER `lock_catalog_version_delete` BEFORE DELETE ON `catalog_versions`
BEGIN
  SELECT RAISE(ABORT, 'immutable catalog version');
END;
--> statement-breakpoint
CREATE TRIGGER `lock_agent_bindings_update` BEFORE UPDATE ON `agent_bindings`
BEGIN
  SELECT RAISE(ABORT, 'immutable agent binding');
END;
--> statement-breakpoint
CREATE TRIGGER `lock_agent_bindings_delete` BEFORE DELETE ON `agent_bindings`
BEGIN
  SELECT RAISE(ABORT, 'immutable agent binding');
END;
