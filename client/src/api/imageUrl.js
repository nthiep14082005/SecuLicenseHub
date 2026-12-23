import axiosClient from './axiosClient';

export function imageUrl(path) {
  if (!path?.startsWith('/uploads/products/')) return path;
  return new URL(path, new URL(axiosClient.defaults.baseURL, window.location.origin)).href;
}
