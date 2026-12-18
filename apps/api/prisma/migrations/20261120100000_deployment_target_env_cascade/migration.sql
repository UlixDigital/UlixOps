-- Allow removing a SiteEnvironment (e.g. staging) even when deploy history references it (A188).
ALTER TABLE "DeploymentTarget" DROP CONSTRAINT "DeploymentTarget_environmentId_fkey";
ALTER TABLE "DeploymentTarget" ADD CONSTRAINT "DeploymentTarget_environmentId_fkey"
  FOREIGN KEY ("environmentId") REFERENCES "SiteEnvironment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
