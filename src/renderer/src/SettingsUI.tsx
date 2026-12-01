import { useId, useState, type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { CaretDownIcon } from '@phosphor-icons/react'

/**
 * Windows 11 风格的设置卡片（对照 Windows Community Toolkit 的 SettingsCard / SettingsExpander）。
 *
 * - 一个设置一张卡：左边图标 + 标题 + 一行说明，控件靠右；窄了控件自己换到下一行。
 * - 有子选项的用 SettingsExpander：头一行放主控件，子选项一行一项收在下面，只嵌一层。
 * - 卡片之间 4px 缝，组之间 24px；需要整体提交的组在底部放一条 SettingsFooter。
 */

interface GroupProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode
  /** 标题右侧的附属信息（状态标签之类） */
  actions?: ReactNode
  children: ReactNode
}

export function SettingsGroup({ title, actions, children, className, ...rest }: GroupProps): React.JSX.Element {
  const headingId = useId()
  return (
    <section className={`set-group ${className ?? ''}`.trim()} aria-labelledby={title ? headingId : undefined} {...rest}>
      {title && (
        <header className="set-group-head">
          <h2 id={headingId}>{title}</h2>
          {actions}
        </header>
      )}
      <div className="set-group-stack">{children}</div>
    </section>
  )
}

interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  /** 靠右的控件 */
  children?: ReactNode
  /** 控件要整行宽（输入框、按钮组）时设 true，控件落到标题下面 */
  wide?: boolean
}

function Header({ icon, title, description }: { icon?: ReactNode; title: ReactNode; description?: ReactNode }): React.JSX.Element {
  return (
    <>
      {icon && <span className="set-icon">{icon}</span>}
      <div className="set-text">
        <div className="set-title">{title}</div>
        {description && <div className="set-desc">{description}</div>}
      </div>
    </>
  )
}

const has = (node: ReactNode): boolean => node !== null && node !== undefined && node !== false

export function SettingsCard({ icon, title, description, children, wide, className, ...rest }: CardProps): React.JSX.Element {
  return (
    <div className={`set-card ${wide ? 'set-card-wide' : ''} ${className ?? ''}`.trim()} {...rest}>
      <Header icon={icon} title={title} description={description} />
      {has(children) && <div className="set-control">{children}</div>}
    </div>
  )
}

interface ExpanderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  /** 头一行靠右的主控件（开关、计数、按钮） */
  control?: ReactNode
  defaultOpen?: boolean
  /**
   * 受控展开：传 true 强制展开、false 强制折叠、undefined 交给用户。
   * 受控时用户点箭头仍然有效——内部状态会跟着翻，再和 openProp 求并集，
   * 所以「传 true 强制展开」不会把箭头锁死（曾经就是这样，关掉开关后子项永远打不开）。
   */
  open?: boolean
  children?: ReactNode
  /** 卡片没有图标时设 true：子行不缩进，否则子行文字比标题多缩进 36px */
  flat?: boolean
}

export function SettingsExpander({ icon, title, description, control, defaultOpen = false, open: openProp, flat, children, className, ...rest }: ExpanderProps): React.JSX.Element {
  const [openState, setOpenState] = useState(defaultOpen)
  // 受控值只能"强制打开"，不能"强制关闭"：用户手动点开的不会被它压回去
  const open = openProp === true || openState
  const toggle = () => setOpenState(!open)
  const panelId = useId()
  const hasChildren = has(children)
  return (
    <div className={`set-expander ${className ?? ''}`.trim()} data-open={(open && hasChildren) || undefined} data-flat={flat || undefined} {...rest}>
      <div className="set-card">
        <Header icon={icon} title={title} description={description} />
        <div className="set-control">
          {control}
          {hasChildren && (
            <button
              type="button"
              className="set-toggle"
              aria-expanded={open}
              aria-controls={panelId}
              aria-label={open ? '收起' : '展开'}
              onClick={toggle}
            >
              <CaretDownIcon size={16} />
            </button>
          )}
        </div>
      </div>
      {hasChildren && open && (
        <div className="set-panel" id={panelId}>
          {children}
        </div>
      )}
    </div>
  )
}

interface RowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode
  description?: ReactNode
  children?: ReactNode
  wide?: boolean
}

/** 展开卡片里的一行子选项 */
export function SettingsRow({ title, description, children, wide, className, ...rest }: RowProps): React.JSX.Element {
  return (
    <div className={`set-row ${wide ? 'set-row-wide' : ''} ${title === null || title === undefined ? 'set-row-bare' : ''} ${className ?? ''}`.trim()} {...rest}>
      {title !== null && title !== undefined && (
        <div className="set-text">
          <div className="set-title">{title}</div>
          {description && <div className="set-desc">{description}</div>}
        </div>
      )}
      {has(children) && <div className="set-control">{children}</div>}
    </div>
  )
}

/** 展开卡片或分组底部的一行操作 */
export function SettingsFooter({ children, className, ...rest }: HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div className={`set-footer ${className ?? ''}`.trim()} {...rest}>
      {children}
    </div>
  )
}

interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'> {
  /** 读屏用的名字；视觉上标题已经写在卡片左边 */
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}

/** Windows 风格的开关：原生 checkbox + role=switch，键盘与读屏照旧可用 */
export function Switch({ label, checked, onChange, className, ...rest }: SwitchProps): React.JSX.Element {
  return (
    <label className={`set-switch ${className ?? ''}`.trim()}>
      <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={(event) => onChange(event.target.checked)} {...rest} />
      <span className="set-switch-track" aria-hidden />
      <span className="set-switch-state">{checked ? '开' : '关'}</span>
    </label>
  )
}
