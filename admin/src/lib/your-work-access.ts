// "Your work" (#2010) is on the development site only until its look with real data is approved.
// Then remove this switch, and add the staff note about the section.
export function yourWorkOnHome(): boolean {
  return import.meta.env.VITE_CMS_DEPLOYMENT_ENVIRONMENT === "development";
}
