// /access/organisation and /access/users show the same organisation-management
// view (members table with role changes + removal, and the invitations section).
// The source client duplicates this across both nav entries; we do the same by
// re-exporting the single implementation.
export { View } from '@/pages/access/users/View'
