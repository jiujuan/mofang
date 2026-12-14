CREATE TABLE `model_restrictions` (
	`scope` text NOT NULL,
	`target` text NOT NULL,
	`reason` text NOT NULL,
	`until_ms` integer,
	PRIMARY KEY(`scope`, `target`, `reason`),
	CONSTRAINT "model_restriction_scope" CHECK("model_restrictions"."scope" in ('route', 'shared_quota', 'gateway')),
	CONSTRAINT "model_restriction_group" CHECK("model_restrictions"."scope" <> 'shared_quota' or json_valid("model_restrictions"."target")),
	CONSTRAINT "model_restriction_reason" CHECK("model_restrictions"."reason" in
    ('authentication_failed', 'permission_denied', 'model_unavailable', 'quota_exhausted', 'rate_limited')),
	CONSTRAINT "model_restriction_until" CHECK(("model_restrictions"."until_ms" is null or "model_restrictions"."until_ms" between 1 and 8640000000000000)
    and ("model_restrictions"."reason" <> 'rate_limited' or "model_restrictions"."until_ms" is not null))
) STRICT;
