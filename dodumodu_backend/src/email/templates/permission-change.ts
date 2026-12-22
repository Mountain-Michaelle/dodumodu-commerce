export interface PermissionChangeData {
  perm: string;
  granted: boolean;
}

export function permissionChangeTemplate(data: PermissionChangeData): { subject: string; text: string } {
  const { perm, granted } = data;
  const subject = granted ? "Dodumo: a permission was granted" : "Dodumo: a permission was removed";
  const text = `Your "${perm}" permission was ${granted ? "granted" : "removed"}.`;
  return { subject, text };
}