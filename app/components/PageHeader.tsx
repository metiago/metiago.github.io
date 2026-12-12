import type { ReactNode } from "react";

type PageHeaderProps = {
  title: string;
  eyebrow?: string;
  lead?: string;
  headingId?: string;
  headingLevel?: 1 | 2;
  className?: string;
  actions?: ReactNode;
};

export default function PageHeader({
  title,
  eyebrow,
  lead,
  headingId,
  headingLevel = 1,
  className = "",
  actions,
}: PageHeaderProps) {
  const Heading = `h${headingLevel}` as const;

  return (
    <header className={`page-header ${className}`.trim()}>
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <Heading id={headingId}>{title}</Heading>
        {lead && <p className="page-lead">{lead}</p>}
      </div>
      {actions}
    </header>
  );
}
