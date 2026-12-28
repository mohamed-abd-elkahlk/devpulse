-- RBAC: extend Role enum. Existing rows keep owner/member; new roles are
-- granted explicitly per project membership (CONTRACTS §1 matrix).
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'maintainer';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'commenter';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'viewer';
