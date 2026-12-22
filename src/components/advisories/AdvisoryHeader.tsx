import type { AdvisoryMeta } from '@/advisories/types'
import { TypeBadge } from './TypeBadge'
import { Badge } from '@/components/ui/badge'
import { getThreatFamilyById } from '@/families/registry'
import { Link } from 'react-router-dom'

interface AdvisoryHeaderProps {
  meta: AdvisoryMeta
  headingLevel?: 1 | 2
}

function formatDate(dateString: string): string {
  const date = new Date(dateString)
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

export function AdvisoryHeader({ meta, headingLevel = 1 }: AdvisoryHeaderProps) {
  const family = getThreatFamilyById(meta.familyId)
  const HeadingTag = headingLevel === 1 ? "h1" : "h2"

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <TypeBadge type={meta.type} />
        {family && (
          <Link to={`/advisories/families/${family.slug}`}>
            <Badge variant="outline" className="bg-teal-500/10 border-teal-500/40 text-teal-200 hover:bg-teal-500/15">
              Family cluster: {family.title}
            </Badge>
          </Link>
        )}
      </div>
      
      <HeadingTag className="text-3xl md:text-4xl font-bold text-white">
        {meta.title}
      </HeadingTag>
      
      <div className="flex flex-wrap items-center gap-4 text-sm text-gray-400">
        <span>
          Published: <span className="text-gray-300">{formatDate(meta.publishedDate)}</span>
        </span>
        
        {meta.updatedDate && (
          <span>
            Updated: <span className="text-gray-300">{formatDate(meta.updatedDate)}</span>
          </span>
        )}
      </div>
      
      {meta.affectedVersions && meta.affectedVersions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-gray-400">Affected:</span>
          {meta.affectedVersions.map((version, index) => (
            <Badge
              key={index}
              variant="outline"
              className="bg-gray-800/50 border-gray-600 text-gray-300"
            >
              {version}
            </Badge>
          ))}
        </div>
      )}
      
      <p className="text-lg text-gray-300 leading-relaxed">
        {meta.description}
      </p>
    </div>
  )
}
