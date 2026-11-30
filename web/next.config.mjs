/** 纯静态导出：`npm run build` 产出 out/，Vercel 或 nginx（宝塔）都可直接托管 */
const nextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
};

export default nextConfig;
