#!/usr/bin/env python3
"""Unified LibreOffice invocation boundary for the documents plugin."""
from __future__ import annotations

import argparse
import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from typing import Mapping, Optional, Sequence

AVAILABLE_ENV = 'SPARK_PREINSTALLED_TOOLS_AVAILABLE'
DESKTOP_GUIDANCE = '预装 LibreOffice 未就绪或已关闭。请用户打开“帮助 → 预装工具”查看状态，并选择等待、打开开关或由 Agent 按 setup.md 安装，避免重复下载。'
INSTALLATION_GUIDANCE = 'LibreOffice not found. Follow this plugin’s env_setup/setup.md installation guidance, then retry through this unified launcher, not soffice directly. Do not skip recalculation or validation.'
PROFILE_TEMPLATE = Path(__file__).resolve().parent / 'libreoffice-profile'
RECALC_MACRO = 'vnd.sun.star.script:Standard.Spark.RecalculateAndSave?language=Basic&location=application'


class LibreOfficeUnavailable(RuntimeError):
    code = 'not-ready'
    exit_code = 69


class LibreOfficeInvocationError(RuntimeError):
    code = 'execution-failed'
    exit_code = 70

    def __init__(self, message, *, exit_code=70):
        super().__init__(message)
        self.exit_code = exit_code


@dataclass(frozen=True)
class InvocationResult:
    source: str
    version: str
    executable: str
    stdout: str
    stderr: str
    # The version used when the system version is used, with the "managed version not used" reason; the caller does not need to split it out of stderr.
    notice: str = ''


async def _settle(task):
    cancelled = False
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            cancelled = True
    return task.result(), cancelled


def _copy_profile(env):
    root = Path(tempfile.mkdtemp(prefix='zcode-libreoffice-', dir=env.get('TMPDIR') or env.get('TEMP')))
    try:
        shutil.copytree(PROFILE_TEMPLATE, root / 'profile')
        return root / 'profile'
    except BaseException:
        shutil.rmtree(root)
        raise


@asynccontextmanager
async def _private_profile(env: Mapping[str, str]):
    creation = asyncio.create_task(asyncio.to_thread(_copy_profile, env))
    try:
        profile = await asyncio.shield(creation)
        yield profile
    finally:
        # File threads cannot be cancelled; wait for creation to finish before cleaning up, so that a leftover directory does not pop up after cancellation.
        profile, cancelled_creation = await _settle(creation)
        _unused, cancelled_cleanup = await _settle(asyncio.create_task(asyncio.to_thread(shutil.rmtree, profile.parent)))
        if cancelled_creation or cancelled_cleanup:
            raise asyncio.CancelledError()


@asynccontextmanager
async def conversion_directory(parent: Path):
    # The conversion directory and the config directory follow the same wrap-up rule for non-cancellable file operations.
    creation = asyncio.create_task(asyncio.to_thread(tempfile.mkdtemp, prefix='.office-convert-', dir=parent))
    try:
        yield Path(await asyncio.shield(creation))
    finally:
        directory, cancelled_creation = await _settle(creation)
        _unused, cancelled_cleanup = await _settle(asyncio.create_task(asyncio.to_thread(shutil.rmtree, directory)))
        if cancelled_creation or cancelled_cleanup:
            raise asyncio.CancelledError()


async def _system_candidates(env: Mapping[str, str]):
    names = ('soffice.com', 'soffice', 'libreoffice') if sys.platform == 'win32' else ('soffice', 'libreoffice')
    candidates = []
    for name in names:
        found = await asyncio.to_thread(shutil.which, name, path=env.get('PATH', ''))
        if found:
            candidates.append(Path(found))
    home = Path(env.get('HOME') or env.get('USERPROFILE') or str(Path.home()))
    if sys.platform == 'darwin':
        candidates.extend([
            Path('/Applications/LibreOffice.app/Contents/MacOS/soffice'),
            home / 'Applications/LibreOffice.app/Contents/MacOS/soffice',
        ])
    elif sys.platform == 'win32':
        # On Windows os.environ is normalized to upper case, and a custom install drive letter must not be lost.
        for base in (
            env.get('PROGRAMFILES') or env.get('ProgramFiles') or 'C:/Program Files',
            env.get('PROGRAMFILES(X86)') or env.get('ProgramFiles(x86)') or 'C:/Program Files (x86)',
        ):
            candidates.append(Path(base) / 'LibreOffice/program/soffice.com')
    elif sys.platform == 'linux':
        candidates.extend(Path(value) for value in (
            '/usr/bin/soffice', '/usr/local/bin/soffice',
            '/usr/lib/libreoffice/program/soffice', '/snap/bin/libreoffice.soffice',
            '/var/lib/flatpak/exports/bin/org.libreoffice.LibreOffice',
        ))
        candidates.extend(await asyncio.to_thread(lambda: sorted(Path('/opt').glob('libreoffice*/program/soffice'))))
    return list(dict.fromkeys(candidates))


async def _stop_process(process):
    if os.name == 'nt':
        # taskkill depends on the root process still being alive; the ownership of a Windows subtree whose launcher exited first is not yet resolved.
        if process.returncode is None:
            stopper = await asyncio.create_subprocess_exec(
                'taskkill', '/PID', str(process.pid), '/T', '/F',
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            await stopper.wait()
        await process.wait()
        return
    else:
        # When the launcher exits first, the child processes still belong to this process group; the launcher exit code must not be used to give up ownership.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    # wait() returns immediately when the launcher has already exited; the config can be released only after the pipes are closed.
    await process.communicate()


async def _execute(
    executable: Path,
    arguments: Sequence[str],
    profile: Path,
    env: Mapping[str, str],
    timeout: float,
    managed: bool = False,
):
    # The macOS native plugin supports system Chinese fonts; an existing headless-only program without this plugin must not be forced to switch.
    process_env = dict(env)
    # A stale pyc in the official package also rewrites the signature file when the macro provider is loaded; this call treats the application directory as read-only.
    process_env['PYTHONDONTWRITEBYTECODE'] = '1'
    if sys.platform == 'darwin' and not managed:
        # The preinstalled entry point is responsible for the backend environment; the system entry point still probes native font capability from the real program directory.
        # The call keeps the link name, and backend files are still probed from the real program directory, so that a link entry does not lose native font capability.
        program = await asyncio.to_thread(executable.resolve)
        native_plugin = program.parent.parent / 'Frameworks/libvclplug_osxlo.dylib'
        if await asyncio.to_thread(native_plugin.is_file):
            process_env.setdefault('SAL_USE_VCLPLUGIN', 'osx')
    args = [str(executable), '-env:UserInstallation=' + profile.as_uri()]
    creation = asyncio.create_task(asyncio.create_subprocess_exec(
        *args, '--headless', '--norestore', *arguments,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=process_env,
        start_new_session=os.name != 'nt',
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
    ))
    process = None
    try:
        # The OS may have already created the process while await has not yet returned; cancellation must not lose this process handle.
        try:
            process = await asyncio.shield(creation)
        except OSError as error:
            # Keep the real launch reason, and let the unified call boundary perform one system fallback.
            raise LibreOfficeInvocationError('LibreOffice could not start: ' + str(error)) from error
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout)
    except (asyncio.TimeoutError, asyncio.CancelledError) as error:
        if process is None:
            process, _cancelled = await _settle(creation)
        cleanup = asyncio.create_task(_stop_process(process))
        # First reclaim this real process group, then let the outer layer release the config.
        _unused, cancelled_cleanup = await _settle(cleanup)
        # A cancellation that arrives during timeout wrap-up still takes priority; otherwise a stop request would be mistaken for a timeout and start a system rerun.
        if cancelled_cleanup:
            raise asyncio.CancelledError()
        if isinstance(error, asyncio.TimeoutError):
            raise LibreOfficeInvocationError('LibreOffice timed out; the document was not validated.', exit_code=124) from error
        raise

    return process.returncode, stdout.decode(errors='replace'), stderr.decode(errors='replace')


async def _find_system(
    profile: Path,
    env: Mapping[str, str],
    candidates: Optional[Sequence[Path]],
    timeout: float,
):
    # Root cause: a program that exists but failed probing (timeout, missing shared library) used to be skipped the same as "not installed", finally reporting "not found" and guiding a reinstall,
    # and the real cause was lost. Only candidates that do not exist count as absent; the first probe failure is handed to the caller to report as is.
    failure = None
    for candidate in candidates if candidates is not None else await _system_candidates(env):
        try:
            # The system entry point may dispatch by the invoked name; resolving the link is only for validation, and the original entry name is kept when executing.
            executable = await asyncio.to_thread(Path(candidate).absolute)
            resolved = await asyncio.to_thread(executable.resolve, strict=True)
            if not await asyncio.to_thread(resolved.is_file):
                continue
        except OSError:
            continue
        try:
            code, stdout, stderr = await _execute(executable, ['--version'], profile, env, min(timeout, 10))
        except (OSError, LibreOfficeInvocationError) as error:
            failure = failure or f'{executable}: {error}'
            continue
        # A self-test of the managed version must not become an admission bar for a program the user already has, and dev builds stay usable too.
        if code == 0:
            reported = re.match(r'^LibreOffice(?:Dev)?\s+(\S+)', stdout.strip())
            return (executable, reported.group(1) if reported else 'unknown'), None
        failure = failure or f'{executable} --version exited with {code}' + (f': {stderr.strip()[:500]}' if stderr.strip() else '')
    return None, failure


async def _prepare_recalculation(profile: Path, filename: Path):
    source = await asyncio.to_thread(filename.resolve, strict=True)
    if not await asyncio.to_thread(source.is_file):
        raise LibreOfficeInvocationError('重算输入不是文件')
    receipt = profile / 'recalculation-result.txt'
    macro = profile / 'user/basic/Standard/Spark.xba'
    text = await asyncio.to_thread(macro.read_text, encoding='utf-8')
    # A file URL encodes quotes and Chinese characters; the raw file name is not spliced into Basic code.
    text = text.replace('__SPARK_INPUT_URI__', source.as_uri()).replace('__SPARK_RECEIPT_URI__', receipt.as_uri())
    await asyncio.to_thread(macro.write_text, text, encoding='utf-8')
    return receipt


async def _invoke_program(executable, arguments, *, source, version, env, timeout, recalculate, managed=False, temporary_outputs=()):
    # Every attempt copies a fresh config and a fresh receipt, so that the receipt of a managed failure cannot make a system rerun be misjudged as successful.
    async with _private_profile(env) as profile:
        # Clean up only temporary artifacts the caller owns; a PDF left by a failed attempt must not pass as the result of the system rerun.
        for output in temporary_outputs:
            _unused, cancelled = await _settle(asyncio.create_task(asyncio.to_thread(output.unlink, missing_ok=True)))
            if cancelled:
                raise asyncio.CancelledError()
        receipt = await _prepare_recalculation(profile, Path(recalculate)) if recalculate is not None else None
        invocation_args = ['--nodefault', RECALC_MACRO] if receipt is not None else arguments
        code, stdout, stderr = await _execute(executable, invocation_args, profile, env, timeout, managed)
        if code:
            raise LibreOfficeInvocationError(f'LibreOffice exited with {code}.\n' + stderr)
        if receipt is not None:
            try:
                outcome = (await asyncio.to_thread(receipt.read_text, encoding='utf-8-sig')).strip()
            except FileNotFoundError as error:
                raise LibreOfficeInvocationError('Missing recalculation receipt; the workbook was not validated.') from error
            if outcome != 'ok':
                raise LibreOfficeInvocationError('Failed recalculation receipt: ' + outcome)
        return InvocationResult(source, version, str(executable), stdout, stderr)


async def run_libreoffice(
    arguments: Sequence[str],
    *,
    timeout: float = 120,
    environment: Optional[Mapping[str, str]] = None,
    candidate_paths: Optional[Sequence[Path]] = None,
    recalculate: Optional[Path] = None,
    temporary_outputs: Sequence[Path] = (),
) -> InvocationResult:
    env = dict(os.environ if environment is None else environment)
    if not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or timeout <= 0:
        raise LibreOfficeInvocationError('timeout 必须是大于零的有限秒数')
    if any(argument.lower().startswith(('-env:userinstallation=', '-env:brand_base_dir=')) for argument in arguments):
        raise LibreOfficeInvocationError('调用参数不能覆盖独立配置或私有字体目录')
    if recalculate is not None and not await asyncio.to_thread(Path(recalculate).is_file):
        # Root cause: a missing input used to be reported only inside the managed attempt, treated as a managed failure, and triggered a system rerun and install guidance.
        # A user argument error is not rerun per the contract, and is reported directly before looking for the program.
        raise LibreOfficeInvocationError(f'重算输入不是文件：{recalculate}')
    outputs = tuple(Path(output) for output in temporary_outputs)
    managed_error = None
    reason = '未就绪或已关闭'
    # The Windows entry point is a shim (spark-soffice.exe), looked up by PATHEXT; on other platforms it is an sh script.
    entry = await asyncio.to_thread(shutil.which, 'spark-soffice', path=env.get('PATH', '')) or await asyncio.to_thread(shutil.which, 'zcode-soffice', path=env.get('PATH', ''))
    if entry:
        try:
            executable = Path(entry)
            async with _private_profile(env) as profile:
                code, stdout, stderr = await _execute(executable, ['--version'], profile, env, min(timeout, 10), managed=True)
                if code:
                    raise LibreOfficeInvocationError(f'LibreOffice exited with {code}.\n' + stderr)
                reported = re.match(r'^LibreOffice(?:Dev)?\s+(\S+)', stdout.strip())
                version = reported.group(1) if reported else 'unknown'
            return await _invoke_program(
                executable, arguments, source='managed', version=version,
                env=env, timeout=timeout, recalculate=recalculate, managed=True, temporary_outputs=outputs,
            )
        except (LibreOfficeInvocationError, OSError, ValueError) as error:
            # The entry point may be deleted after lookup; finish the process and config wrap-up first, then rerun once with the system version.
            # CancelledError is not caught here: a user cancellation must never start another document operation.
            managed_error = error
            reason = '运行失败：' + str(error)
    async with _private_profile(env) as profile:
        system, system_failure = await _find_system(profile, env, candidate_paths, timeout)
    if system is None:
        message = f'受管版本未使用：{reason}\n'
        if system_failure is not None:
            # When the system program is installed but cannot run, report the reason directly; the install guidance for "not found" would lead to a duplicate installation.
            message += f'系统 LibreOffice 无法运行：{system_failure}\n'
        # The desktop first explains the status and lets the user choose, then gives install steps, to avoid downloading twice alongside background preparation.
        if env.get(AVAILABLE_ENV):
            message += DESKTOP_GUIDANCE + '\n'
        if system_failure is not None:
            raise LibreOfficeInvocationError(message.rstrip('\n')) from managed_error
        message += INSTALLATION_GUIDANCE
        if managed_error is not None:
            raise LibreOfficeInvocationError(message, exit_code=getattr(managed_error, 'exit_code', 70)) from managed_error
        raise LibreOfficeUnavailable(message)
    executable, version = system
    notice = f'Using system LibreOffice {version}. 受管版本未使用：{reason}\n'
    try:
        result = await _invoke_program(
            executable, arguments, source='system', version=version,
            env=env, timeout=timeout, recalculate=recalculate, temporary_outputs=outputs,
        )
    except (LibreOfficeInvocationError, OSError, ValueError) as error:
        # The system version runs only once; the final error keeps both the managed and the system reasons, and no retry loop forms.
        raise LibreOfficeInvocationError(notice + str(error), exit_code=getattr(error, 'exit_code', 70)) from error
    return InvocationResult(result.source, result.version, result.executable, result.stdout, notice + result.stderr, notice.rstrip('\n'))


async def _with_cli_signals(operation, terminate):
    task = asyncio.current_task()
    loop = asyncio.get_running_loop()
    if os.name != 'nt':
        loop.add_signal_handler(signal.SIGTERM, terminate, task)
    try:
        return await operation
    finally:
        if os.name != 'nt':
            loop.remove_signal_handler(signal.SIGTERM)


def run_cli_operation(operation):
    # The format CLI also has to hook into cancellation wrap-up, otherwise SIGTERM would bypass the coroutine finally and leave an independent child process.
    termination_requested = False
    def terminate(task):
        nonlocal termination_requested
        termination_requested = True
        task.cancel()
    try:
        return asyncio.run(_with_cli_signals(operation, terminate))
    except asyncio.CancelledError as error:
        # Task propagation in Python 3.9 loses the cancellation message; outside the event loop the CLI owner restores the signal reason.
        if termination_requested:
            raise asyncio.CancelledError('SIGTERM') from error
        raise


async def _run_cli(options):
    arguments = options.arguments if options.command == 'run' else ['--version']
    if arguments and arguments[0] == '--':
        arguments = arguments[1:]
    result = await run_libreoffice(
        arguments, timeout=options.timeout,
        recalculate=options.file if options.command == 'recalc' else None,
    )
    if result.stderr:
        print(result.stderr, file=sys.stderr, end='' if result.stderr.endswith('\n') else '\n')
    if options.command == 'check':
        print(json.dumps({
            'status': 'ready', 'source': result.source,
            'version': result.version, 'executable': result.executable,
        }, ensure_ascii=False))
    elif result.stdout:
        print(result.stdout, end='' if result.stdout.endswith('\n') else '\n')
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description='Run document operations with an isolated LibreOffice profile.')
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('check', 'run', 'recalc'):
        command = commands.add_parser(name)
        command.add_argument('--timeout', type=float, default=120)
        if name == 'run':
            command.add_argument('arguments', nargs=argparse.REMAINDER)
        if name == 'recalc':
            command.add_argument('file', type=Path)
    options = parser.parse_args(argv)
    try:
        return run_cli_operation(_run_cli(options))
    except (LibreOfficeUnavailable, LibreOfficeInvocationError) as error:
        print(str(error), file=sys.stderr)
        return error.exit_code
    except (OSError, ValueError) as error:
        print('LibreOffice invocation failed: ' + str(error), file=sys.stderr)
        return 70
    except asyncio.CancelledError as error:
        return 143 if error.args == ('SIGTERM',) else 130
    except KeyboardInterrupt:
        return 130


if __name__ == '__main__':
    raise SystemExit(main())
