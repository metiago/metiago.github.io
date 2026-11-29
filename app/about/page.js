import { Image } from "react-bootstrap";

export default function About() {
  return (
    <article className="reading-width about-page">          
      <div className="text-center mb-4">
        <Image src="/images/profile/me.png" alt="me" className="img-fluid rounded-circle" width={140}/>
      </div>
      <div>
        <p>
          Hi, I&apos;m Tiago! I&apos;m a software engineer focused on turning complex problems into scalable, reliable enterprise systems. 
          Grounded in computer programming fundamentals and years of hands-on Java development, I&apos;ve built everything 
          from lightweight web apps to heavy-duty enterprise architectures.
        </p>
        <p>
          <strong>Just Experiments</strong> is where I step outside production constraints to document my ongoing research, 
          technical explorations, and software prototypes.
        </p>
      </div>
    </article>
  );
}
