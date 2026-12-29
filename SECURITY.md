# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 2.0.x   | :white_check_mark: |
| < 2.0   | :x:                |

Within 2.0.x, use 2.0.2 or later.

## Plan Files

The server reads, writes and moves plan files only inside the plans folder, whatever a tool call or a file in that folder says. It accepts plain names only and does not follow symbolic links in the folder. The folder itself may be a link. This has limits:

- **Another process that can write to the plans folder** can replace a file or a folder with a link between the check and the use. Opening a file refuses a link in that moment too, except on Windows. Moving a file, creating the archive folder, and looking up whether a file exists, its date and its size have only the check before. On macOS, `promote_plan` or the saving of a new file can then give the target of such a link a name in the plans folder.
- **A hard link** cannot be told from the file itself, so a hard link in the plans folder is read and written like any other file.

## Reporting a Vulnerability

If you discover a security vulnerability, please report it responsibly:

1. **Do NOT** open a public issue
2. Email: henrychong-ai@gmail.com
3. Include:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Suggested fix (if any)

## Response Timeline

- **Acknowledgment**: Within 48 hours
- **Initial Assessment**: Within 7 days
- **Resolution**: Dependent on severity and complexity

## Disclosure Policy

- We will work with you to understand and resolve the issue
- We will credit reporters in release notes (unless anonymity is requested)
- We ask that you give us reasonable time to address the issue before public disclosure

Thank you for helping keep Yggdrasil-MCP secure.
