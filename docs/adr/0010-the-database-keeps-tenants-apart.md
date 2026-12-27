<!-- only: postgres -->

# The database itself keeps tenants apart

**What.** Postgres has a forced row-level security policy on each tenant table. The app connects as a role that owns nothing and cannot skip a policy. A second role owns the tables and runs the migrations. The stores also filter on the tenant.

**Why.** One forgotten `WHERE` shows the data of one customer to another. With the policy, that mistake returns no rows.

**What we gave up.** Two roles to set up on each host. Each read and write needs a short transaction that says which tenant it is for. A migration that changes rows has to lift the policy first, or it changes nothing.

<!-- end -->
