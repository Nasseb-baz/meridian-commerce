# Baseline dependency security review

Reviewed on 27 November 2026 with the locked development and runtime packages. The command was docker compose exec -T app composer audit --locked --format=json --no-interaction. Composer exited 1 and identified 59 advisories across 14 packages. Eleven results had no severity rating in the feed.

| Critical | High | Medium | Low | Unrated |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 15 | 25 | 7 | 11 |

## Runtime impact

| Dependency and severity | Advisory impact and baseline exposure |
| --- | --- |
| Laravel 11.44.2, critical CVE-2026-114509 | Laravel's built-in TokenGuard can accept unauthorized credentials. This checkout's active API guard is the JWT package and its web guard is session-backed. The vulnerable TokenGuard path is outside the configured authentication flow. The published patch for this specific advisory starts at Laravel 11.56.1 on the 11.x line. |
| Laravel 11.44.2, high email validation advisory | The default email validator can allow unsafe line breaks. Registration validates user-supplied email addresses, and confirmations use them as recipients. The current SMTP destination is the local Mailpit sink. Connecting external delivery would increase the impact. |
| Symfony HTTP Foundation 7.2.5, two high advisories | CVE-2026-108082 concerns unauthenticated request-header parsing and can exhaust CPU. This shared HTTP parsing path matters for the Laravel replicas and is the most direct availability risk for this stack. CVE-2025-64500 concerns path interpretation at an authorization boundary. The audit established the affected version. Application-specific access bypass was outside this verification. |
| Symfony MIME 7.2.4, one high advisory | CVE-2026-45067 can affect address handling and SMTP command construction. The order listener sends to an address supplied during registration. SMTP uses the internal Mailpit service in this baseline. The separate Symfony Sendmail advisory concerns the Sendmail transport, while this environment uses SMTP. |
| Guzzle 7.9.3, one high advisory, plus medium Guzzle and PSR-7 advisories | Affected cases include destination validation, redirects, cookies and proxy credentials. The current order workflow publishes to a configured internal Reverb endpoint. Reassess if outbound destinations or redirects become user-controlled. |
| CommonMark 2.6.1, eight high and six medium advisories | Certain Markdown parsing paths can exhaust CPU or memory, and some rendering options affect HTML or link safety. Confirmations render a repository-owned Blade/Markdown template. The request path has no general-purpose Markdown endpoint. |
| Symfony YAML, one high advisory and additional findings | Crafted YAML can exhaust parser resources. Current Compose and application configuration use repository-controlled files. Review before accepting user-provided YAML. |

[Laravel TokenGuard advisory](https://github.com/advisories/GHSA-f9x3-7vq9-cph6) · [Laravel email validation advisory](https://github.com/advisories/GHSA-5vg9-5847-vvmq) · [Symfony HTTP Foundation ReDoS](https://symfony.com/cve-2026-108082) · [Symfony path handling advisory](https://symfony.com/blog/cve-2025-64500-incorrect-parsing-of-path-info-can-lead-to-limited-authorization-bypass) · [Symfony MIME advisory](https://symfony.com/cve-2026-45067)

Additional findings cover Symfony routing, URL generation, forwarded-header handling, IDN normalization and filesystem path validation. Risk rises when the application trusts external forwarding metadata, creates URLs from supplied hosts or accepts untrusted file paths. The lockfile findings establish affected versions. Reachability of each path depends on the application configuration and entry point.

## Development tools

PHPUnit 10.5.45 has high-severity CVE-2026-24765 in PHPT code-coverage processing. The baseline runs repository-owned PHP test cases in the isolated test service. Avoid accepting arbitrary PHPT fixtures. PsySH has a medium-severity finding in working-directory configuration loading. Limit tinker/PsySH use to the verified repository. [PHPUnit advisory](https://github.com/sebastianbergmann/phpunit/security/advisories/GHSA-vvj3-c3rp-c85p)

## Scope of the verification

The loopback-only stack passed Phase 1 functional verification. Keep this runtime local for the university demo. Serving it to untrusted clients or routing mail off the machine requires dependency remediation and another advisory check. Composer's advisory policy rejected the prior resolution attempt within the existing Laravel 11 constraint. A supported framework upgrade has a wider regression surface and is separate from this Phase 1 checkpoint. The audit establishes known dependency risk and does not exercise exploit payloads. [Laravel support policy](https://laravel.com/docs/11.x/releases#support-policy)
