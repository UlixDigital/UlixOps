-- Phase 5.2 (A199): a company's Owner. Self-approves risky actions inside the company.
ALTER TYPE "Role" ADD VALUE 'OWNER' AFTER 'SUPER_ADMIN';
