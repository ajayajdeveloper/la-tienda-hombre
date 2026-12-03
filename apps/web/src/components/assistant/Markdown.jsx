import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { parseBlocks } from '../../lib/miniMarkdown.js'
import styles from './Markdown.module.css'

function Inline({ parts, onNavigate }) {
  return parts.map((part, i) => {
    if (part.type === 'bold') return <strong key={i}>{part.text}</strong>
    if (part.type === 'link') {
      return (
        <Link key={i} to={part.href} className="link" onClick={onNavigate}>
          {part.text}
        </Link>
      )
    }
    return <Fragment key={i}>{part.text}</Fragment>
  })
}

/** Renders AI text safely: see lib/miniMarkdown.js for why there's no HTML. */
export default function Markdown({ text, onNavigate }) {
  return (
    <div className={styles.md}>
      {parseBlocks(text).map((block, i) => {
        if (block.type === 'heading') {
          return (
            <h3 key={i} className={styles.heading}>
              <Inline parts={block.inline} onNavigate={onNavigate} />
            </h3>
          )
        }
        if (block.type === 'table') {
          return (
            <div key={i} className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    {block.header.map((cell, j) => (
                      <th key={j} scope="col">
                        <Inline parts={cell} onNavigate={onNavigate} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, j) => (
                        <td key={j}>
                          <Inline parts={cell} onNavigate={onNavigate} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (block.type === 'list') {
          return (
            <ul key={i} className={styles.list}>
              {block.items.map((item, j) => (
                <li key={j}>
                  <Inline parts={item} onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          )
        }
        return (
          <p key={i}>
            <Inline parts={block.inline} onNavigate={onNavigate} />
          </p>
        )
      })}
    </div>
  )
}
