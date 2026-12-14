<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IConfig;
use OCP\IGroupManager;
use OCP\IURLGenerator;
use OCP\IUserManager;
use OCP\Security\ISecureRandom;
use Psr\Log\LoggerInterface;

/**
 * A group's public link: the group's own chat ("<Group> – Chat"), shared with people without an
 * account. Since 1.28.0 guests join the group's own conversation and calls, so
 * they meet the members in one call; once in, they can read its chat history and shared files.
 * Since 1.37.0 there is no password and no Waiting Room: the link is simply the group chat's own
 * address, shown to global admins with a copy button. Anyone holding it joins as a guest, since
 * group chats are public conversations (type 3). A group whose chat still carries a password or
 * lobby from 1.29.0-1.36.0 keeps them until cleared in the conversation's settings.
 * Since 1.41.0 a global admin can tick "Use Password" in the dialog: that sets a freshly generated
 * password on the group chat (shown once; Talk keeps only a hash), and unticking it clears the
 * password. Members are participants and never see the prompt. No Waiting Room either way.
 *
 * Before 1.28.0 the link created a separate "<Group> – Public" room; app config
 * `public_room.<collectiveId>` still holds those tokens so ResourceResolver keeps them apart
 * from the group chats. Nothing writes it any more.
 */
class PublicRoomService {
    public const KEY = 'public_room.';

    public function __construct(
        private CollectivesAdapter $collectives,
        private ResourceResolver $resolver,
        private GroupAdminService $admin,
        private IConfig $config,
        private IUserManager $users,
        private IGroupManager $groups,
        private IURLGenerator $urlGenerator,
        private ISecureRandom $random,
        private LoggerInterface $logger,
    ) {
    }

    /**
     * What the Talk button needs for the project room $token.
     *
     * @return array{canManage:bool, project:?array{id:int,name:string}, room:?array{token:string,url:string,hasPassword:bool}}
     */
    public function status(string $uid, string $token): array {
        $canManage = $this->admin->isAdmin($uid);
        $project = $canManage ? $this->projectForRoom($uid, $token) : null;
        return [
            'canManage' => $canManage && $project !== null,
            'project' => $project === null ? null : ['id' => $project['id'], 'name' => $project['name']],
            'room' => $project === null ? null : $this->linkFor($token),
        ];
    }

    /** @return array{token:string,url:string,hasPassword:bool}|null the group chat's link, for a chat the viewer manages */
    private function linkFor(string $token): ?array {
        try {
            return $this->roomInfo($token) + ['hasPassword' => $this->groupRoom($token)->hasPassword()];
        } catch (\Throwable) {
            return null;
        }
    }

    /**
     * "Use Password": on sets a new password (returned once, Talk keeps a hash); off clears it.
     * Global admins, on a group's own chat, only.
     *
     * @return array{room:array{token:string,url:string,hasPassword:bool}, password:?string}
     */
    public function setUsePassword(string $uid, string $token, bool $on): array {
        if (!$this->admin->isAdmin($uid)) {
            throw new GroupAdminException('global admins only');
        }
        if ($this->projectForRoom($uid, $token) === null) {
            throw new GroupAdminException('not a group chat');
        }
        $room = $this->groupRoom($token);
        $roomService = \OC::$server->get(\OCA\Talk\Service\RoomService::class);
        if ($room->getType() !== \OCA\Talk\Room::TYPE_PUBLIC) {
            $roomService->setType($room, \OCA\Talk\Room::TYPE_PUBLIC);
        }
        $password = $on ? $this->newPassword() : '';
        $roomService->setPassword($room, $password);
        return ['room' => $this->roomInfo($token) + ['hasPassword' => $on], 'password' => $on ? $password : null];
    }

    /** 20 characters from an unambiguous alphabet: easy to read out, about 100 bits. */
    private function newPassword(): string {
        return $this->random->generate(20, 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789');
    }

    private function groupRoom(string $token): \OCA\Talk\Room {
        return \OC::$server->get(\OCA\Talk\Manager::class)->getRoomByToken($token);
    }

    /** @return array{id:int,name:string}|null the group whose own chat room is $token */
    public function projectForRoom(string $uid, string $token): ?array {
        if ($token === '' || strlen($token) > 64) {
            return null;
        }
        foreach ($this->collectives->listForUser($uid) as $c) {
            $room = $this->resolver->talkRoom($c);
            if ($room !== null && $room['token'] === $token) {
                return ['id' => (int)$c['id'], 'name' => (string)$c['name']];
            }
        }
        return null;
    }

    /** @return array{token:string,url:string} */
    private function roomInfo(string $token): array {
        return [
            'token' => $token,
            'url' => $this->urlGenerator->linkToRouteAbsolute('spreed.Page.showCall', ['token' => $token]),
        ];
    }
}
