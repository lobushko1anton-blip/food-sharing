export function dishEditLink(dishId: string): string {
  return `/my-dishes/${encodeURIComponent(dishId)}/edit`;
}
