import { useId } from 'react'

/**
 * 应用标识：蓝紫渐变圆角方块 + 白色鲸尾/星火图形。
 * 侧边栏、欢迎页、设置弹窗都用同一个；尺寸由外部 width/height 控制。
 */
export const LogoMark = ({ size = 32 }: { size?: number }) => {
  const id = useId().replace(/:/g, '')
  const gradient = `logo-gradient-${id}`
  const shine = `logo-shine-${id}`
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label="DeepSeek Chat"
      className="ds-logo-mark"
    >
      <defs>
        <linearGradient id={gradient} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop stopColor="#38BDF8" />
          <stop offset="0.45" stopColor="#2563EB" />
          <stop offset="1" stopColor="#1E3A8A" />
        </linearGradient>
        <linearGradient id={shine} x1="8" y1="6" x2="56" y2="40" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FFFFFF" stopOpacity="0.38" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="17" fill={`url(#${gradient})`} />
      <rect x="2" y="2" width="60" height="30" rx="17" fill={`url(#${shine})`} />
      {/* 鲸尾：一条上翘的弧线，末端分叉 */}
      <path
        d="M12 42.5c6.6 1.1 12-1.2 16.4-6.6 3.3-4 7.2-6.3 12.2-6.9-2.4 2.9-3.2 6.2-2.5 9.8 3.6.9 6.4 2.7 8.6 5.4-5 .9-9.1.1-12.5-2.3-2.2 4.8-6.2 8-12.2 9.6-3.8 1-7 1.4-9.8 2.5z"
        fill="#FFFFFF"
        fillOpacity="0.96"
      />
      {/* 星火 */}
      <path
        d="M45.5 13.5l1.5 4.4 4.4 1.5-4.4 1.5-1.5 4.4-1.5-4.4-4.4-1.5 4.4-1.5z"
        fill="#FFFFFF"
        fillOpacity="0.95"
      />
      <circle cx="19.5" cy="18.5" r="1.8" fill="#FFFFFF" fillOpacity="0.7" />
    </svg>
  )
}



